"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  formatOrderStatusLabel,
  formatReadableError,
  formatRupeesFromPaise,
  type PreviewCardData,
} from "@/lib/chat-display";
import {
  checkOrClearStaleSession,
  clearTabSessionActive,
  type SessionProfile,
  type SessionUser,
} from "@/lib/session";
import {
  canConfirmPreviewByVoice,
  extractFinalAssistantText,
  getSpeechRecognitionConstructor,
  hasSpeechSynthesis,
  type BrowserSpeechRecognition,
  type SpeechLang,
} from "@/lib/voice";
import type { GenieUIMessage, ToolTraceEvent } from "@/server/chat";

interface OrderStatusItem {
  dishId: string;
  name: string;
  quantity: number;
  lineTotalPaise: number;
}

interface TrackedOrder {
  id: string;
  status: string;
  cancellable: boolean;
  totalPaise: number;
  etaMinutes: number;
  items: OrderStatusItem[];
}

interface OrderChatNote {
  id: string;
  orderId: string;
  status: string;
  text: string;
}

const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED"]);

interface CartWarning {
  code: string;
  message: string;
  dishId?: string;
}

interface CartItem {
  dishId: string;
  name: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  safe: boolean;
  addedBy?: string;
}

interface HostGroupState {
  id: string;
  status: "open" | "closed";
  expiresAt: string;
  sharePath?: string;
}

interface CartData {
  cartId: string | null;
  version: number;
  restaurant: {
    id: string;
    name: string;
    cuisine: string;
    isOpenNow: boolean;
  } | null;
  items: CartItem[];
  itemCount: number;
  subtotalPaise: number;
  totalPaise: number;
  etaMinutes: number | null;
  warnings: CartWarning[];
}

function findActivePreview(
  messages: GenieUIMessage[],
  cart: CartData | null
): { toolCallId: string; preview: PreviewCardData } | null {
  let latest: { toolCallId: string; preview: PreviewCardData } | null = null;
  let lastPreviewIndex = -1;
  let cursor = 0;

  for (const message of messages) {
    if (message.role !== "assistant") {
      const text = message.parts
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join(" ")
        .toLowerCase();
      if (latest && /\b(no|cancel|nahi|stop)\b/.test(text)) {
        latest = null;
      }
      cursor += 1;
      continue;
    }

    for (const part of message.parts) {
      if (part.type !== "data-toolTrace") continue;
      const trace = part.data;
      if (trace.isError) continue;

      if (trace.toolName === "add_to_cart" || trace.toolName === "place_order") {
        latest = null;
      } else if (trace.toolName === "preview_order" && trace.preview) {
        latest = { toolCallId: trace.toolCallId, preview: trace.preview };
        lastPreviewIndex = cursor;
      }
    }
    cursor += 1;
  }

  if (!latest) return null;
  if (cart && cart.version !== latest.preview.cartVersion) return null;
  if (lastPreviewIndex < 0) return null;
  return latest;
}

interface SuggestionItem {
  dish: {
    id: string;
    name: string;
    pricePaise: number;
  };
  restaurant: {
    id: string;
    name: string;
  };
  etaMinutes: number | null;
}

interface SuggestionsPayload {
  mealSlot: string;
  hints: string[];
  weather: { temperatureC: number; rainMm: number } | null;
  suggestions: SuggestionItem[];
}

function formatProfileSummary(profile: SessionProfile): string[] {
  const chips: string[] = [profile.city, profile.diet];
  if (profile.allergens.length > 0) {
    chips.push(`no ${profile.allergens.join(", ")}`);
  }
  if (profile.budgetPaise !== null) {
    chips.push(`budget ${formatRupeesFromPaise(profile.budgetPaise)}`);
  }
  return chips;
}

const EXAMPLE_PROMPTS = [
  "Order something spicy under ₹300 that arrives in 30 minutes",
  "Kuch spicy mangao, 300 ke andar",
  "Find a high-rated South Indian dish and add it to my cart",
];

export default function ChatWorkspace() {
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [profile, setProfile] = useState<SessionProfile | null>(null);
  const [input, setInput] = useState("");
  const [cart, setCart] = useState<CartData | null>(null);
  const [cartError, setCartError] = useState<string | null>(null);
  const [cartLoading, setCartLoading] = useState(false);
  const [trackedOrderId, setTrackedOrderId] = useState<string | null>(null);
  const [activeOrder, setActiveOrder] = useState<TrackedOrder | null>(null);
  const [streamReconnecting, setStreamReconnecting] = useState(false);
  const [orderNotes, setOrderNotes] = useState<OrderChatNote[]>([]);
  const [suggestions, setSuggestions] = useState<SuggestionsPayload | null>(null);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  const [speechRecSupported, setSpeechRecSupported] = useState(false);
  const [speechSynthSupported, setSpeechSynthSupported] = useState(false);
  const [speechLang, setSpeechLang] = useState<SpeechLang>("en-IN");
  const [listening, setListening] = useState(false);
  const [readRepliesAloud, setReadRepliesAloud] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [groupOrder, setGroupOrder] = useState<HostGroupState | null>(null);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const lastSpokenMessageIdRef = useRef<string | null>(null);
  const prevStatusRef = useRef<string>("ready");
  const activePreviewRef = useRef<{ toolCallId: string; preview: PreviewCardData } | null>(null);
  const confirmPreviewRef = useRef<(preview: PreviewCardData) => void>(() => {});
  const lastOrderStatusRef = useRef<Record<string, string>>({});
  const seenToolCallIdsRef = useRef<Set<string>>(new Set());
  const endRef = useRef<HTMLDivElement | null>(null);

  const transport = useMemo(
    () => new DefaultChatTransport({ api: "/api/chat" }),
    []
  );

  const { messages, setMessages, sendMessage, status, stop, error, clearError } =
    useChat<GenieUIMessage>({
      transport,
    });

  const handleSignedOut = useCallback(() => {
    clearTabSessionActive();
    stop();
    setUser(null);
    setProfile(null);
    setCart(null);
    setCartError(null);
    setTrackedOrderId(null);
    setActiveOrder(null);
    setOrderNotes([]);
    setSuggestions(null);
    setSuggestionsError(null);
    setGroupOrder(null);
    setGroupError(null);
    setMessages([]);
    lastOrderStatusRef.current = {};
    seenToolCallIdsRef.current.clear();
  }, [setMessages, stop]);

  const handleLogout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    handleSignedOut();
  }, [handleSignedOut]);

  const refreshCart = useCallback(async () => {
    setCartLoading(true);
    try {
      const res = await fetch("/api/cart", { cache: "no-store" });
      if (res.status === 401) {
        handleSignedOut();
        return;
      }
      if (!res.ok) {
        const text = await res.text();
        setCartError(formatReadableError(text));
        return;
      }
      const data = (await res.json()) as { cart: CartData };
      setCart(data.cart);
      setCartError(null);
    } catch (err) {
      setCartError(formatReadableError(err));
    } finally {
      setCartLoading(false);
    }
  }, [handleSignedOut]);

  const recordOrderUpdate = useCallback((order: TrackedOrder) => {
    setActiveOrder(order);
    const prev = lastOrderStatusRef.current[order.id];
    if (prev !== order.status) {
      lastOrderStatusRef.current[order.id] = order.status;
      const shortId = order.id.slice(0, 8);
      const label = formatOrderStatusLabel(order.status);
      setOrderNotes((existing) => [
        ...existing,
        {
          id: `${order.id}-${order.status}-${Date.now()}`,
          orderId: order.id,
          status: order.status,
          text:
            prev === undefined
              ? `Tracking order #${shortId}: ${label}`
              : `Order #${shortId} status changed: ${formatOrderStatusLabel(prev)} → ${label}`,
        },
      ]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    checkOrClearStaleSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          setUser(null);
          setProfile(null);
          setCheckingAuth(false);
          return;
        }
        setUser(session.user);
        setProfile(session.profile);
        setCheckingAuth(false);
        void refreshCart();
        try {
          const ordRes = await fetch("/api/orders", { cache: "no-store" });
          if (!active || !ordRes.ok) return;
          const ordData = (await ordRes.json()) as { orders?: TrackedOrder[] };
          const latest = ordData.orders?.[0];
          if (latest) {
            recordOrderUpdate(latest);
            if (!TERMINAL_STATUSES.has(latest.status)) {
              setTrackedOrderId(latest.id);
            }
          }
        } catch {
          // Ignore non-fatal initial order lookup failure.
        }
      })
      .catch((err) => {
        if (active) {
          setCheckingAuth(false);
          setCartError(formatReadableError(err));
        }
      });
    return () => {
      active = false;
    };
  }, [refreshCart, recordOrderUpdate]);

  // Subscribe to SSE order status updates; reconnect and re-read status on host timeout.
  useEffect(() => {
    if (checkingAuth || !user || !trackedOrderId) return;

    let cancelled = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const closeSource = () => {
      if (source) {
        source.close();
        source = null;
      }
    };

    const scheduleReconnect = () => {
      if (cancelled) return;
      setStreamReconnecting(true);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void reconnect();
      }, 1500);
    };

    const connect = () => {
      if (cancelled) return;
      closeSource();
      source = new EventSource(
        `/api/orders/${encodeURIComponent(trackedOrderId)}/stream`
      );

      source.addEventListener("status", (event) => {
        if (cancelled) return;
        setStreamReconnecting(false);
        try {
          const order = JSON.parse((event as MessageEvent).data) as TrackedOrder;
          recordOrderUpdate(order);
          if (TERMINAL_STATUSES.has(order.status)) {
            closeSource();
          }
        } catch {
          // Ignore malformed event payload.
        }
      });

      source.addEventListener("timeout", () => {
        if (cancelled) return;
        closeSource();
        scheduleReconnect();
      });

      source.addEventListener("error", () => {
        if (cancelled) return;
        closeSource();
        scheduleReconnect();
      });
    };

    const reconnect = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(
          `/api/orders/${encodeURIComponent(trackedOrderId)}`,
          { cache: "no-store" }
        );
        if (res.status === 401) {
          handleSignedOut();
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as { order?: TrackedOrder };
          if (data.order) {
            recordOrderUpdate(data.order);
            if (TERMINAL_STATUSES.has(data.order.status)) {
              setStreamReconnecting(false);
              return;
            }
          }
        }
      } catch {
        // Still attempt reopening EventSource after transient network error.
      }
      connect();
    };

    connect();

    return () => {
      cancelled = true;
      closeSource();
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, [checkingAuth, user, trackedOrderId, recordOrderUpdate, handleSignedOut]);

  // Refresh the cart panel and start tracking newly placed orders on new tool traces.
  useEffect(() => {
    if (checkingAuth || !user) return;
    let sawNewToolCall = false;
    let placedOrderId: string | null = null;
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      for (const part of message.parts) {
        if (part.type !== "data-toolTrace") continue;
        const trace = part.data;
        if (!seenToolCallIdsRef.current.has(trace.toolCallId)) {
          seenToolCallIdsRef.current.add(trace.toolCallId);
          sawNewToolCall = true;
          if (trace.toolName === "place_order" && !trace.isError && trace.orderId) {
            placedOrderId = trace.orderId;
          }
        }
      }
    }
    if (sawNewToolCall) {
      void refreshCart();
    }
    if (placedOrderId) {
      setTrackedOrderId(placedOrderId);
    }
  }, [messages, checkingAuth, user, refreshCart]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status, orderNotes]);

  const activePreview = useMemo(
    () => findActivePreview(messages, cart),
    [messages, cart]
  );

  const busy = status === "submitted" || status === "streaming";

  const stopSpeaking = useCallback(() => {
    if (typeof window !== "undefined" && hasSpeechSynthesis(window)) {
      window.speechSynthesis.cancel();
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setSpeechRecSupported(getSpeechRecognitionConstructor(window) !== null);
    setSpeechSynthSupported(hasSpeechSynthesis(window));
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
      if (hasSpeechSynthesis(window)) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    const prevStatus = prevStatusRef.current;
    prevStatusRef.current = status;
    if (!readRepliesAloud || !speechSynthSupported) return;
    if (status !== "ready" || prevStatus === "ready") return;

    const latestAssistant = [...messages]
      .reverse()
      .find((m) => m.role === "assistant");
    if (!latestAssistant) return;
    if (lastSpokenMessageIdRef.current === latestAssistant.id) return;

    const finalReply = extractFinalAssistantText(latestAssistant.parts);
    if (!finalReply) return;

    lastSpokenMessageIdRef.current = latestAssistant.id;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(finalReply);
    utterance.lang = speechLang;
    window.speechSynthesis.speak(utterance);
  }, [messages, status, readRepliesAloud, speechSynthSupported, speechLang]);

  useEffect(() => {
    if (!readRepliesAloud) {
      stopSpeaking();
    }
  }, [readRepliesAloud, stopSpeaking]);

  const handleStartGroupOrder = useCallback(async () => {
    setGroupBusy(true);
    setGroupError(null);
    try {
      const res = await fetch("/api/group", { method: "POST" });
      if (res.status === 401) {
        handleSignedOut();
        return;
      }
      if (!res.ok) {
        setGroupError(formatReadableError(await res.text()));
        return;
      }
      const data = (await res.json()) as {
        group: HostGroupState;
        sharePath: string;
      };
      setGroupOrder({ ...data.group, sharePath: data.sharePath });
    } catch (err) {
      setGroupError(formatReadableError(err));
    } finally {
      setGroupBusy(false);
    }
  }, [handleSignedOut]);

  const handleCloseGroupOrder = useCallback(async () => {
    setGroupBusy(true);
    setGroupError(null);
    try {
      const res = await fetch("/api/group/close", { method: "POST" });
      if (res.status === 401) {
        handleSignedOut();
        return;
      }
      if (!res.ok) {
        setGroupError(formatReadableError(await res.text()));
        return;
      }
      const data = (await res.json()) as { group: HostGroupState };
      setGroupOrder(data.group);
    } catch (err) {
      setGroupError(formatReadableError(err));
    } finally {
      setGroupBusy(false);
    }
  }, [handleSignedOut]);

  const handleSuggest = useCallback(async () => {
    setSuggestionsLoading(true);
    setSuggestionsError(null);
    try {
      const res = await fetch("/api/suggestions", { cache: "no-store" });
      if (res.status === 401) {
        handleSignedOut();
        return;
      }
      if (!res.ok) {
        setSuggestionsError(formatReadableError(await res.text()));
        return;
      }
      const data = (await res.json()) as SuggestionsPayload;
      setSuggestions(data);
    } catch (err) {
      setSuggestionsError(formatReadableError(err));
    } finally {
      setSuggestionsLoading(false);
    }
  }, [handleSignedOut]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || busy || !user) return;
    clearError();
    void sendMessage({ text: trimmed });
    setInput("");
  }

  function handleConfirmPreview(preview: PreviewCardData) {
    if (busy || !user) return;
    clearError();
    const confirmType = preview.needsConfirmation ? "high_value" : "order";
    void sendMessage(
      { text: "yes" },
      { body: { confirmClick: { type: confirmType } } }
    );
  }

  activePreviewRef.current = activePreview;
  confirmPreviewRef.current = handleConfirmPreview;

  function handleToggleListening() {
    if (typeof window === "undefined") return;
    const RecognitionCtor = getSpeechRecognitionConstructor(window);
    if (!RecognitionCtor) return;

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      return;
    }

    stopSpeaking();
    setVoiceNote(null);

    const recognition = new RecognitionCtor();
    recognition.lang = speechLang;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    let finalTranscript = "";
    recognition.onstart = () => {
      stopSpeaking();
      setListening(true);
    };
    recognition.onspeechstart = () => {
      stopSpeaking();
    };
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const piece = res?.[0]?.transcript ?? "";
        if (res?.isFinal) {
          finalTranscript += piece;
        } else {
          interim += piece;
        }
      }
      const display = (finalTranscript || interim).trim();
      if (display) {
        setInput(display);
      }
    };
    recognition.onerror = (event) => {
      if (event.error && event.error !== "aborted" && event.error !== "no-speech") {
        setVoiceNote(`Mic error: ${event.error}`);
      }
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      const finalText = finalTranscript.trim();
      const previewNow = activePreviewRef.current;
      if (
        finalText &&
        canConfirmPreviewByVoice({
          transcript: finalText,
          hasActivePreview: previewNow !== null,
        }) &&
        previewNow
      ) {
        setInput("");
        setVoiceNote(`Confirmed preview with spoken "${finalText}".`);
        confirmPreviewRef.current(previewNow.preview);
      }
    };

    recognitionRef.current = recognition;
    recognition.start();
  }

  function handleCancelPreview() {
    if (busy || !user) return;
    clearError();
    void sendMessage({ text: "no, cancel" });
  }

  if (checkingAuth) {
    return (
      <main className="container chat-container">
        <nav className="nav">
          <h1>Twiggy Genie</h1>
        </nav>
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Loading Genie...
          </p>
        </div>
      </main>
    );
  }

  if (!user || !profile) {
    return (
      <main className="container chat-container">
        <nav className="nav">
          <h1>Twiggy Genie</h1>
          <div className="nav-links">
            <Link className="btn secondary btn-sm" href="/login">
              Log in
            </Link>
            <Link className="btn btn-sm" href="/signup">
              Sign up
            </Link>
          </div>
        </nav>

        <div className="chat-layout">
          <section className="card chat-shell" aria-label="Genie chat preview">
            <div className="chat-messages guest-chat-messages">
              <div className="chat-bubble assistant">
                <div className="chat-role">Genie</div>
                <div className="chat-text">
                  Hi! I&apos;m Genie, your Twiggy food ordering assistant. Log in
                  or sign up so I can search, filter, and order safely using your
                  diet, allergens, city, and budget.
                </div>
              </div>

              <div className="guest-examples">
                <div className="muted" style={{ fontSize: "0.85rem" }}>
                  Try asking after you sign in:
                </div>
                <div className="guest-example-list">
                  {EXAMPLE_PROMPTS.map((prompt) => (
                    <div key={prompt} className="guest-example-chip">
                      &ldquo;{prompt}&rdquo;
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="guest-cta-bar">
              <Link className="btn" href="/login">
                Log in to start chatting
              </Link>
              <Link className="btn secondary" href="/signup">
                Create account
              </Link>
            </div>
          </section>

          <aside className="card cart-panel" aria-label="Getting started">
            <h2>Safe by default</h2>
            <ul className="guest-feature-list">
              <li>Enforces your diet (veg, Jain, eggetarian, nonveg) in code</li>
              <li>Blocks dishes containing your allergens</li>
              <li>Shows order preview &amp; asks before placing</li>
              <li>Double-checks high-value orders above ₹2,000</li>
              <li>
                Manage your preferences &amp; MCP tokens under{" "}
                <strong>Profile &amp; tokens</strong> after signing in
              </li>
            </ul>
            <p className="muted" style={{ fontSize: "0.82rem", margin: "0.75rem 0 0" }}>
              MCP endpoint: <code>/mcp</code> (Bearer token required)
            </p>
          </aside>
        </div>
      </main>
    );
  }

  const profileChips = formatProfileSummary(profile);

  return (
    <main className="container chat-container">
      <nav className="nav">
        <div className="brand-block">
          <h1>Twiggy Genie</h1>
          <div className="profile-chip-row" aria-label="Active profile">
            <span className="profile-user-name">{user.name}</span>
            {profileChips.map((chip) => (
              <span key={chip} className="profile-chip">
                {chip}
              </span>
            ))}
          </div>
        </div>
        <div className="nav-links">
          <Link className="btn secondary btn-sm" href="/profile">
            Profile &amp; tokens
          </Link>
          <button
            type="button"
            className="secondary btn-sm"
            onClick={() => void handleLogout()}
          >
            Log out
          </button>
        </div>
      </nav>

      <div className="chat-layout">
        <section className="card chat-shell" aria-label="Chat">
          <div className="chat-messages">
            {messages.length === 0 && (
              <div className="guest-examples">
                <p className="muted" style={{ margin: 0 }}>
                  Ask for food using your saved profile preferences — e.g.
                  &ldquo;something spicy under ₹300 within 30 minutes&rdquo;.
                </p>
                <div className="guest-example-list">
                  {EXAMPLE_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="secondary btn-sm"
                      disabled={busy}
                      onClick={() => setInput(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((message) => (
              <div
                key={message.id}
                className={`chat-bubble ${message.role === "user" ? "user" : "assistant"}`}
              >
                <div className="chat-role">
                  {message.role === "user" ? "You" : "Genie"}
                </div>
                {message.parts.map((part, index) => {
                  if (part.type === "text") {
                    return (
                      <div key={index} className="chat-text">
                        {part.text}
                      </div>
                    );
                  }
                  if (part.type === "data-toolTrace") {
                    const trace: ToolTraceEvent = part.data;
                    const label = trace.summary ?? trace.toolName;
                    return (
                      <details
                        key={trace.toolCallId}
                        className={`tool-trace ${trace.isError ? "error" : ""}`}
                      >
                        <summary>
                          <span className="tool-trace-summary">{label}</span>
                          <span className="muted tool-trace-meta">
                            {trace.durationMs}ms
                          </span>
                        </summary>
                        <div className="tool-trace-body">
                          <div>
                            <strong>Tool:</strong> {trace.toolName}
                          </div>
                          <div>
                            <strong>Input:</strong> {trace.input}
                          </div>
                          <div>
                            <strong>Result:</strong> {trace.result}
                          </div>
                        </div>
                      </details>
                    );
                  }
                  return null;
                })}
              </div>
            ))}

            {activePreview && (
              <div className="preview-card" role="region" aria-label="Order preview">
                <div className="preview-header">
                  <strong>Order preview</strong>
                  <span className="muted">
                    {activePreview.preview.restaurantName}
                  </span>
                </div>
                <ul className="preview-items">
                  {activePreview.preview.items.map((item) => (
                    <li key={item.dishId}>
                      <span>
                        {item.quantity} × {item.name}
                      </span>
                      <span>{formatRupeesFromPaise(item.lineTotalPaise)}</span>
                    </li>
                  ))}
                </ul>
                <div className="preview-meta">
                  <div>
                    <strong>Total:</strong>{" "}
                    {formatRupeesFromPaise(activePreview.preview.totalPaise)}
                  </div>
                  <div>
                    <strong>ETA:</strong> {activePreview.preview.etaMinutes} min
                  </div>
                  {activePreview.preview.deliveryAddress && (
                    <div className="muted">
                      Deliver to: {activePreview.preview.deliveryAddress}
                    </div>
                  )}
                </div>
                {activePreview.preview.needsConfirmation && (
                  <div className="alert warning">
                    This order is over ₹2,000. Confirm the high-value total
                    first before placing.
                  </div>
                )}
                <div className="preview-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleConfirmPreview(activePreview.preview)}
                  >
                    {activePreview.preview.needsConfirmation
                      ? "Confirm high value"
                      : "Confirm"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={handleCancelPreview}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {orderNotes.map((note) => (
              <div key={note.id} className="order-status-note" role="status">
                <span>{note.text}</span>
              </div>
            ))}

            {status === "submitted" && (
              <p className="muted">Thinking...</p>
            )}
            <div ref={endRef} />
          </div>

          {error && (
            <div className="alert error" role="alert">
              {formatReadableError(error)}
            </div>
          )}

          {suggestionsError && (
            <div className="alert error" role="alert">
              {suggestionsError}
            </div>
          )}

          {suggestions && (
            <div className="alert" role="status" aria-live="polite">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <strong style={{ fontSize: "0.85rem" }}>
                  Suggestions · {suggestions.hints.join(", ")}
                  {suggestions.weather
                    ? ` (${Math.round(suggestions.weather.temperatureC)}°C${suggestions.weather.rainMm > 0 ? `, ${suggestions.weather.rainMm}mm rain` : ""})`
                    : ""}
                </strong>
                <button
                  type="button"
                  className="secondary btn-sm"
                  onClick={() => setSuggestions(null)}
                >
                  Dismiss
                </button>
              </div>
              {suggestions.suggestions.length === 0 ? (
                <p className="muted" style={{ margin: "0.35rem 0 0" }}>
                  No open safe dishes match your profile right now.
                </p>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", marginTop: "0.4rem" }}>
                  {suggestions.suggestions.map((item) => (
                    <button
                      key={item.dish.id}
                      type="button"
                      className="secondary btn-sm"
                      onClick={() =>
                        setInput(`order ${item.dish.name} from ${item.restaurant.name}`)
                      }
                    >
                      {item.dish.name} · {formatRupeesFromPaise(item.dish.pricePaise)}
                      {item.etaMinutes !== null ? ` · ${item.etaMinutes}m` : ""}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {voiceNote && (
            <div className="muted" role="status" style={{ fontSize: "0.82rem", marginBottom: "0.35rem" }}>
              {voiceNote}
            </div>
          )}

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "0.5rem",
              flexWrap: "wrap",
              marginBottom: "0.4rem",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
              {speechSynthSupported && (
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.35rem",
                    fontSize: "0.82rem",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={readRepliesAloud}
                    onChange={(e) => setReadRepliesAloud(e.target.checked)}
                  />
                  Read replies aloud
                </label>
              )}
              {speechRecSupported && (
                <button
                  type="button"
                  className="secondary btn-sm"
                  disabled={listening}
                  onClick={() =>
                    setSpeechLang((prev) =>
                      prev === "en-IN" ? "hi-IN" : "en-IN"
                    )
                  }
                  title="Switch voice recognition language"
                >
                  {speechLang}
                </button>
              )}
            </div>
            <button
              type="button"
              className="secondary btn-sm"
              disabled={busy || suggestionsLoading}
              onClick={() => void handleSuggest()}
            >
              {suggestionsLoading ? "Suggesting..." : "Suggest something"}
            </button>
          </div>

          <form className="chat-form" onSubmit={handleSubmit}>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="What would you like to eat?"
              disabled={busy}
            />
            {speechRecSupported && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                aria-pressed={listening}
                aria-label={listening ? "Stop listening" : `Speak (${speechLang})`}
                onClick={handleToggleListening}
                title={listening ? "Stop listening" : `Speak (${speechLang})`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "2.5rem",
                  height: "2.5rem",
                  padding: 0,
                  borderRadius: "9999px",
                  flexShrink: 0,
                  ...(listening
                    ? {
                        color: "#dc2626",
                        borderColor: "#dc2626",
                        background: "#fef2f2",
                      }
                    : {}),
                }}
              >
                {listening ? (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <rect x="5" y="5" width="14" height="14" rx="2.5" />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="3" width="6" height="11" rx="3" />
                    <path d="M5 10a7 7 0 0 0 14 0" />
                    <line x1="12" y1="17" x2="12" y2="21" />
                    <line x1="8" y1="21" x2="16" y2="21" />
                  </svg>
                )}
              </button>
            )}
            {busy ? (
              <button
                type="button"
                className="secondary"
                onClick={() => stop()}
              >
                Stop
              </button>
            ) : (
              <button type="submit" disabled={!input.trim()}>
                Send
              </button>
            )}
          </form>
        </section>

        <aside className="card cart-panel" aria-label="Cart">
          <div className="cart-header">
            <h2>Your cart</h2>
            <button
              type="button"
              className="secondary btn-sm"
              onClick={() => void refreshCart()}
              disabled={cartLoading}
            >
              {cartLoading ? "..." : "Refresh"}
            </button>
          </div>

          {cartError && (
            <div className="alert error" role="alert">
              {cartError}
            </div>
          )}

          {!cart || cart.items.length === 0 ? (
            <p className="muted">Your cart is empty.</p>
          ) : (
            <>
              {cart.restaurant && (
                <div className="cart-restaurant">
                  <strong>{cart.restaurant.name}</strong>
                  <span className="muted">
                    {cart.restaurant.cuisine}
                    {!cart.restaurant.isOpenNow ? " · Closed" : ""}
                  </span>
                </div>
              )}

              <ul className="cart-items">
                {cart.items.map((item) => (
                  <li key={item.dishId}>
                    <span>
                      {item.quantity} × {item.name}
                      {item.addedBy && (
                        <span className="muted" style={{ display: "block", fontSize: "0.75rem" }}>
                          Added by {item.addedBy}
                        </span>
                      )}
                    </span>
                    <span>{formatRupeesFromPaise(item.lineTotalPaise)}</span>
                  </li>
                ))}
              </ul>

              <div className="cart-totals">
                <div className="cart-total-row">
                  <strong>Total</strong>
                  <strong>{formatRupeesFromPaise(cart.totalPaise)}</strong>
                </div>
                <div className="cart-total-row muted">
                  <span>ETA</span>
                  <span>
                    {cart.etaMinutes !== null ? `${cart.etaMinutes} min` : "—"}
                  </span>
                </div>
              </div>
            </>
          )}

          {cart && cart.warnings.length > 0 && (
            <div className="cart-warnings">
              {cart.warnings.map((w, idx) => (
                <div key={`${w.code}-${idx}`} className="alert warning">
                  {w.message}
                </div>
              ))}
            </div>
          )}

          <div
            style={{
              marginTop: "0.75rem",
              paddingTop: "0.75rem",
              borderTop: "1px solid var(--border)",
              display: "grid",
              gap: "0.45rem",
            }}
          >
            {groupError && (
              <div className="alert error" role="alert">
                {groupError}
              </div>
            )}
            {groupOrder?.status === "open" ? (
              <>
                <div style={{ fontSize: "0.82rem" }}>
                  <strong>Group order open</strong>{" "}
                  <span className="muted">
                    (expires {new Date(groupOrder.expiresAt).toLocaleTimeString()})
                  </span>
                </div>
                {groupOrder.sharePath && (
                  <input
                    type="text"
                    readOnly
                    aria-label="Group order share link"
                    value={
                      typeof window !== "undefined"
                        ? `${window.location.origin}${groupOrder.sharePath}`
                        : groupOrder.sharePath
                    }
                    onFocus={(e) => e.currentTarget.select()}
                  />
                )}
                <button
                  type="button"
                  className="secondary btn-sm"
                  disabled={groupBusy}
                  onClick={() => void handleCloseGroupOrder()}
                >
                  {groupBusy ? "..." : "Close group order"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="secondary btn-sm"
                disabled={groupBusy}
                onClick={() => void handleStartGroupOrder()}
              >
                {groupBusy ? "Starting..." : "Start group order"}
              </button>
            )}
          </div>

          {activeOrder && (
            <div className="order-panel-box" role="status" aria-live="polite">
              <div className="order-panel-header">
                <strong>Order #{activeOrder.id.slice(0, 8)}</strong>
                <span className="status-badge">
                  {formatOrderStatusLabel(activeOrder.status)}
                </span>
              </div>
              <div className="cart-total-row muted">
                <span>Total</span>
                <span>{formatRupeesFromPaise(activeOrder.totalPaise)}</span>
              </div>
              <div className="cart-total-row muted">
                <span>ETA</span>
                <span>{activeOrder.etaMinutes} min</span>
              </div>
              {streamReconnecting && (
                <div className="muted order-reconnecting">
                  Reconnecting for live updates...
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
