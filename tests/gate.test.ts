import { createMCPClient } from "@ai-sdk/mcp";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { createTwiggyMcpHandler } from "@/mcp/server";
import { createAuthService } from "@/server/auth";
import { createCartService } from "@/server/cart";
import { createChatService, type ToolTraceEvent } from "@/server/chat";
import {
  buildGateStateFromMessages,
  evaluatePlaceOrderGate,
  isClearYes,
  recordCartChange,
  recordPreview,
  type GateTranscriptMessage,
} from "@/server/gate";
import { createOrderService } from "@/server/order";
import { createPreviewService } from "@/server/preview";
import { createSearchService } from "@/server/search";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCartRepository } from "./helpers/memory-cart-repo";
import { createMemoryCatalogRepository } from "./helpers/memory-catalog-repo";
import { createMemoryOrderRepository } from "./helpers/memory-order-repo";

// 12:30 IST on 2026-12-23 so daytime restaurants are deterministically open.
const SERVICE_NOW = new Date("2026-12-23T07:00:00.000Z");

const SAMPLE_RESTAURANTS: RestaurantRow[] = [
  {
    id: "r_mtr",
    name: "MTR Kitchen",
    city: "Bengaluru",
    cuisine: "South Indian",
    description: "Classic tiffin room.",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.7,
    openHours: "07:00-23:00",
    openTimeMinutes: 7 * 60,
    closeTimeMinutes: 23 * 60,
    isOpen: true,
    priceBand: 2,
  },
];

const SAMPLE_DISHES: DishRow[] = [
  {
    id: "d_dosa",
    restaurantId: "r_mtr",
    name: "Masala Dosa",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 15000,
    prepMinutes: 12,
    rating: 4.6,
  },
  {
    id: "d_thali",
    restaurantId: "r_mtr",
    name: "Royal Feast Thali",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 125000,
    prepMinutes: 20,
    rating: 4.8,
  },
];

const ZERO_USAGE = {
  inputTokens: {
    total: 5,
    noCache: 5,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: {
    total: 5,
    text: 5,
    reasoning: undefined,
  },
};

function setupHarness() {
  const authMem = createMemoryAuthRepository();
  const catalogRepo = createMemoryCatalogRepository(
    SAMPLE_RESTAURANTS,
    SAMPLE_DISHES
  );
  const cartMem = createMemoryCartRepository();
  const orderMem = createMemoryOrderRepository({
    authStore: authMem.store,
    cartStore: cartMem.store,
    getRestaurants: () => SAMPLE_RESTAURANTS,
    getDishes: () => SAMPLE_DISHES,
  });

  const authService = createAuthService(authMem.repo);
  const searchService = createSearchService(
    catalogRepo,
    authService,
    () => SERVICE_NOW
  );
  const cartService = createCartService(
    cartMem.repo,
    catalogRepo,
    authService,
    () => SERVICE_NOW
  );
  const previewService = createPreviewService(
    orderMem.repo,
    cartMem.repo,
    catalogRepo,
    authService,
    () => SERVICE_NOW
  );
  const orderService = createOrderService(orderMem.repo, () => SERVICE_NOW);

  const mcpHandler = createTwiggyMcpHandler(authService, {
    searchService,
    cartService,
    previewService,
    orderService,
  });

  const handlerFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const req = new Request(input, init);
    return mcpHandler(req);
  };

  return {
    authService,
    cartService,
    previewService,
    orderStore: orderMem.store,
    handlerFetch,
  };
}

function userMsg(text: string): GateTranscriptMessage {
  return { role: "user", parts: [{ type: "text", text }] };
}

function previewMsg(meta: {
  cartVersion: number;
  totalPaise: number;
  needsConfirmation: boolean;
  confirmationId: string | null;
}): GateTranscriptMessage {
  return {
    role: "assistant",
    parts: [
      {
        type: "data-toolTrace",
        data: {
          toolCallId: `prev_${meta.cartVersion}`,
          toolName: "preview_order",
          input: "{}",
          result: "preview",
          isError: false,
          durationMs: 10,
          gateMeta: { kind: "preview", ...meta },
        },
      },
      { type: "text", text: "Shall I place it?" },
    ],
  };
}

function cartChangeMsg(cartVersion: number): GateTranscriptMessage {
  return {
    role: "assistant",
    parts: [
      {
        type: "data-toolTrace",
        data: {
          toolCallId: `cart_${cartVersion}`,
          toolName: "add_to_cart",
          input: "{}",
          result: "updated",
          isError: false,
          durationMs: 10,
          gateMeta: { kind: "cart_change", cartVersion },
        },
      },
    ],
  };
}

function parseSseDataEvents(body: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      events.push(JSON.parse(payload) as Record<string, unknown>);
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return events;
}

describe("isClearYes", () => {
  it("accepts clear yes replies including Hinglish", () => {
    for (const phrase of [
      "yes",
      "Yes!",
      "haan",
      "ha",
      "haan ji",
      "theek hai",
      "kar do",
      "ok",
      "okay",
      "confirm",
      "place it",
      "yes, please",
      "ok, go ahead",
      "order kar do",
      "looks good, place it",
    ]) {
      expect(isClearYes(phrase), `expected "${phrase}" to be clear yes`).toBe(
        true
      );
    }
  });

  it("rejects no, maybe, questions, and yes-with-changes", () => {
    for (const phrase of [
      "",
      "no",
      "nope",
      "nahi",
      "mat karo",
      "ruko",
      "maybe",
      "probably",
      "not sure",
      "yes?",
      "yes, but make it two",
      "yes, but swap it",
      "yes but swap the paneer",
      "ok, also add coke",
      "confirm, wait",
      "cancel it",
      "make it two",
      "swap the paneer",
    ]) {
      expect(isClearYes(phrase), `expected "${phrase}" to be rejected`).toBe(
        false
      );
    }
  });
});

describe("gate state machine", () => {
  it("blocks when model tries place_order at once with no preview", () => {
    const state = buildGateStateFromMessages([userMsg("order masala dosa")]);
    const decision = evaluatePlaceOrderGate(state, { currentCartVersion: 1 });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.code).toBe("PREVIEW_REQUIRED");
      expect(decision.suggestedFix).toContain("preview_order");
    }
  });

  it('allows Hinglish yes words and blocks Hinglish no words after preview', () => {
    for (const reply of ["haan", "ha", "theek hai", "kar do", "order kar do"]) {
      const state = buildGateStateFromMessages([
        userMsg("dosa mangao"),
        previewMsg({
          cartVersion: 1,
          totalPaise: 15000,
          needsConfirmation: false,
          confirmationId: "cid-1",
        }),
        userMsg(reply),
      ]);
      expect(
        evaluatePlaceOrderGate(state, { currentCartVersion: 1 }),
        `Hinglish yes "${reply}" should be allowed`
      ).toEqual({ allowed: true });
    }

    for (const reply of ["nahi", "mat karo", "ruko"]) {
      const state = buildGateStateFromMessages([
        userMsg("dosa mangao"),
        previewMsg({
          cartVersion: 1,
          totalPaise: 15000,
          needsConfirmation: false,
          confirmationId: "cid-1",
        }),
        userMsg(reply),
      ]);
      const decision = evaluatePlaceOrderGate(state, { currentCartVersion: 1 });
      expect(
        decision.allowed,
        `Hinglish no "${reply}" should be blocked`
      ).toBe(false);
      if (!decision.allowed) {
        expect(decision.code).toBe("USER_CONFIRMATION_REQUIRED");
      }
    }
  });

  it('blocks on "no", "maybe", and "yes, but swap it"', () => {
    for (const reply of ["no", "maybe", "yes, but swap it"]) {
      const state = buildGateStateFromMessages([
        userMsg("dosa please"),
        previewMsg({
          cartVersion: 1,
          totalPaise: 15000,
          needsConfirmation: false,
          confirmationId: "cid-1",
        }),
        userMsg(reply),
      ]);
      const decision = evaluatePlaceOrderGate(state, { currentCartVersion: 1 });
      expect(decision.allowed, `reply "${reply}" should be blocked`).toBe(
        false
      );
      if (!decision.allowed) {
        expect(decision.code).toBe("USER_CONFIRMATION_REQUIRED");
      }
    }
  });

  it("invalidates an old yes after a cart change", () => {
    const state = buildGateStateFromMessages([
      userMsg("dosa please"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 15000,
        needsConfirmation: false,
        confirmationId: "cid-1",
      }),
      userMsg("yes"),
      cartChangeMsg(2),
      previewMsg({
        cartVersion: 2,
        totalPaise: 30000,
        needsConfirmation: false,
        confirmationId: "cid-2",
      }),
    ]);

    const decision = evaluatePlaceOrderGate(state, { currentCartVersion: 2 });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.code).toBe("USER_CONFIRMATION_REQUIRED");
    }
  });

  it("blocks and resets gate when live cart version changed externally", () => {
    const state = buildGateStateFromMessages([
      userMsg("dosa please"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 15000,
        needsConfirmation: false,
        confirmationId: "cid-1",
      }),
      userMsg("yes"),
    ]);

    const decision = evaluatePlaceOrderGate(state, { currentCartVersion: 2 });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.code).toBe("CART_CHANGED");
    }
    expect(state.preview).toBeNull();
    expect(state.finalOrderConfirmed).toBe(false);
  });

  it("allows Confirm button click after preview", () => {
    const state = buildGateStateFromMessages(
      [
        userMsg("dosa please"),
        previewMsg({
          cartVersion: 1,
          totalPaise: 15000,
          needsConfirmation: false,
          confirmationId: "cid-1",
        }),
        userMsg("Confirm order button"),
      ],
      { type: "order" }
    );
    expect(evaluatePlaceOrderGate(state, { currentCartVersion: 1 })).toEqual({
      allowed: true,
    });
  });

  it("requires separate high-value confirmation when total is over ₹2,000", () => {
    // 1. Model skipped initial high-value preview -> single "yes" must NOT authorize order.
    const skippedState = buildGateStateFromMessages([
      userMsg("two feast thalis"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 250000,
        needsConfirmation: false,
        confirmationId: "cid-hv",
      }),
      userMsg("yes"),
    ]);
    const skippedDecision = evaluatePlaceOrderGate(skippedState, {
      currentCartVersion: 1,
    });
    expect(skippedDecision.allowed).toBe(false);
    if (!skippedDecision.allowed) {
      expect(skippedDecision.code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
    }

    // 2. Proper two-step confirmation:
    const afterFirstYes = buildGateStateFromMessages([
      userMsg("two feast thalis"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 250000,
        needsConfirmation: true,
        confirmationId: null,
      }),
      userMsg("yes"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 250000,
        needsConfirmation: false,
        confirmationId: "cid-hv",
      }),
    ]);
    const beforeFinalYes = evaluatePlaceOrderGate(afterFirstYes, {
      currentCartVersion: 1,
    });
    expect(beforeFinalYes.allowed).toBe(false);
    if (!beforeFinalYes.allowed) {
      expect(beforeFinalYes.code).toBe("USER_CONFIRMATION_REQUIRED");
    }

    // 3. Separate second yes after final preview -> allowed.
    const confirmedAll = buildGateStateFromMessages([
      userMsg("two feast thalis"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 250000,
        needsConfirmation: true,
        confirmationId: null,
      }),
      userMsg("yes"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 250000,
        needsConfirmation: false,
        confirmationId: "cid-hv",
      }),
      userMsg("confirm"),
    ]);
    expect(
      evaluatePlaceOrderGate(confirmedAll, { currentCartVersion: 1 })
    ).toEqual({ allowed: true });

    // 4. Exactly ₹2,000 (200000 paise) is NOT high-value.
    const exactState = buildGateStateFromMessages([
      userMsg("food"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 200000,
        needsConfirmation: false,
        confirmationId: "cid-2000",
      }),
      userMsg("yes"),
    ]);
    expect(
      evaluatePlaceOrderGate(exactState, { currentCartVersion: 1 })
    ).toEqual({ allowed: true });
  });

  it("recordCartChange clears prior preview and confirmations", () => {
    const state = buildGateStateFromMessages([
      userMsg("food"),
      previewMsg({
        cartVersion: 1,
        totalPaise: 15000,
        needsConfirmation: false,
        confirmationId: "cid-1",
      }),
      userMsg("yes"),
    ]);
    expect(evaluatePlaceOrderGate(state, { currentCartVersion: 1 }).allowed).toBe(
      true
    );
    recordCartChange(state);
    expect(evaluatePlaceOrderGate(state, { currentCartVersion: 2 }).allowed).toBe(
      false
    );
    recordPreview(state, {
      cartVersion: 2,
      totalPaise: 30000,
      needsConfirmation: false,
      confirmationId: "cid-2",
    });
    expect(evaluatePlaceOrderGate(state, { currentCartVersion: 2 }).allowed).toBe(
      false
    );
  });
});

describe("chatService yes-gate integration with real /mcp", () => {
  it("blocks place_order when model tries it immediately and creates no order", async () => {
    const { authService, cartService, previewService, orderStore, handlerFetch } =
      setupHarness();
    const { user } = await authService.signup({
      email: "gate1@example.com",
      password: "password123",
      name: "Gate User",
      city: "Bengaluru",
      diet: "veg",
    });
    await cartService.setItemQuantity(user.id, { dishId: "d_dosa", quantity: 1 });
    const preview = await previewService.createPreview(user.id, {});

    let step = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "try_place",
                  toolName: "place_order",
                  input: JSON.stringify({
                    confirmationId: preview.confirmationId,
                  }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: undefined },
                  usage: ZERO_USAGE,
                },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t1" },
              {
                type: "text-delta",
                id: "t1",
                delta: "Shall I place it?",
              },
              { type: "text-end", id: "t1" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage: ZERO_USAGE,
              },
            ],
          }),
        };
      },
    });

    const chatService = createChatService({
      authService,
      getModel: () => model,
      createMcpClient: async ({ mcpUrl, bearerToken }) =>
        createMCPClient({
          transport: {
            type: "http",
            url: mcpUrl,
            headers: { Authorization: `Bearer ${bearerToken}` },
            fetch: handlerFetch,
            redirect: "error",
          },
        }),
    });

    const response = await chatService.streamChat({
      userId: user.id,
      mcpUrl: "http://localhost:3000/mcp",
      rawBody: {
        messages: [
          {
            id: "u1",
            role: "user",
            parts: [{ type: "text", text: "order masala dosa now" }],
          },
        ],
      },
    });

    const events = parseSseDataEvents(await response.text());
    const trace = events.find((e) => e.type === "data-toolTrace")?.data as
      | ToolTraceEvent
      | undefined;

    expect(trace?.toolName).toBe("place_order");
    expect(trace?.isError).toBe(true);
    expect(trace?.result).toContain("PREVIEW_REQUIRED");
    expect(orderStore.orders.size).toBe(0);
  });

  it("allows place_order only after preview + separate clear yes (haan)", async () => {
    const { authService, cartService, orderStore, handlerFetch } =
      setupHarness();
    const { user } = await authService.signup({
      email: "gate2@example.com",
      password: "password123",
      name: "Gate Happy",
      city: "Bengaluru",
      diet: "veg",
    });
    await cartService.setItemQuantity(user.id, { dishId: "d_dosa", quantity: 1 });

    // Turn 1: agent previews order.
    let turn1Step = 0;
    let previewId = "";
    const turn1Model = new MockLanguageModelV4({
      doStream: async () => {
        turn1Step += 1;
        if (turn1Step === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "prev_1",
                  toolName: "preview_order",
                  input: "{}",
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: undefined },
                  usage: ZERO_USAGE,
                },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t1" },
              { type: "text-delta", id: "t1", delta: "Total ₹150. Shall I place it?" },
              { type: "text-end", id: "t1" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage: ZERO_USAGE,
              },
            ],
          }),
        };
      },
    });

    const chatService1 = createChatService({
      authService,
      getModel: () => turn1Model,
      createMcpClient: async ({ mcpUrl, bearerToken }) =>
        createMCPClient({
          transport: {
            type: "http",
            url: mcpUrl,
            headers: { Authorization: `Bearer ${bearerToken}` },
            fetch: handlerFetch,
            redirect: "error",
          },
        }),
    });

    const res1 = await chatService1.streamChat({
      userId: user.id,
      mcpUrl: "http://localhost:3000/mcp",
      rawBody: {
        messages: [
          {
            id: "u1",
            role: "user",
            parts: [{ type: "text", text: "ready to order" }],
          },
        ],
      },
    });

    const events1 = parseSseDataEvents(await res1.text());
    const prevTrace = events1.find((e) => e.type === "data-toolTrace")?.data as
      | ToolTraceEvent
      | undefined;
    expect(prevTrace?.gateMeta?.kind).toBe("preview");
    if (prevTrace?.gateMeta?.kind === "preview") {
      previewId = prevTrace.gateMeta.confirmationId ?? "";
    }
    expect(previewId).toBeTruthy();

    // Turn 2: user replies "haan" -> agent places order.
    let turn2Step = 0;
    const turn2Model = new MockLanguageModelV4({
      doStream: async () => {
        turn2Step += 1;
        if (turn2Step === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "place_1",
                  toolName: "place_order",
                  input: JSON.stringify({ confirmationId: previewId }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: undefined },
                  usage: ZERO_USAGE,
                },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t2" },
              { type: "text-delta", id: "t2", delta: "Order placed!" },
              { type: "text-end", id: "t2" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage: ZERO_USAGE,
              },
            ],
          }),
        };
      },
    });

    const chatService2 = createChatService({
      authService,
      getModel: () => turn2Model,
      createMcpClient: async ({ mcpUrl, bearerToken }) =>
        createMCPClient({
          transport: {
            type: "http",
            url: mcpUrl,
            headers: { Authorization: `Bearer ${bearerToken}` },
            fetch: handlerFetch,
            redirect: "error",
          },
        }),
    });

    const res2 = await chatService2.streamChat({
      userId: user.id,
      mcpUrl: "http://localhost:3000/mcp",
      rawBody: {
        messages: [
          {
            id: "u1",
            role: "user",
            parts: [{ type: "text", text: "ready to order" }],
          },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "data-toolTrace",
                id: prevTrace!.toolCallId,
                data: prevTrace,
              },
              { type: "text", text: "Total ₹150. Shall I place it?" },
            ],
          },
          {
            id: "u2",
            role: "user",
            parts: [{ type: "text", text: "haan" }],
          },
        ],
      },
    });

    const events2 = parseSseDataEvents(await res2.text());
    const placeTrace = events2.find((e) => e.type === "data-toolTrace")?.data as
      | ToolTraceEvent
      | undefined;

    expect(placeTrace?.toolName).toBe("place_order");
    expect(placeTrace?.isError).toBe(false);
    expect(orderStore.orders.size).toBe(1);
  });
});
