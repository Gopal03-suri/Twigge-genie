import { HIGH_VALUE_THRESHOLD_PAISE } from "./preview";

export type ConfirmClickKind = "order" | "high_value";

export interface ConfirmClick {
  type: ConfirmClickKind;
}

export interface PreviewGateMeta {
  kind: "preview";
  cartVersion: number;
  totalPaise: number;
  needsConfirmation: boolean;
  confirmationId: string | null;
}

export interface CartChangeGateMeta {
  kind: "cart_change";
  cartVersion: number | null;
}

export type ToolGateMeta = PreviewGateMeta | CartChangeGateMeta;

export interface GatePreviewSnapshot {
  cartVersion: number;
  totalPaise: number;
  needsConfirmation: boolean;
  confirmationId: string | null;
  requiresHighValueConfirm: boolean;
}

export interface GateState {
  preview: GatePreviewSnapshot | null;
  highValuePreviewSeen: boolean;
  highValueConfirmed: boolean;
  finalOrderConfirmed: boolean;
}

export type GateBlockCode =
  | "PREVIEW_REQUIRED"
  | "CART_CHANGED"
  | "USER_CONFIRMATION_REQUIRED"
  | "HIGH_VALUE_CONFIRMATION_REQUIRED"
  | "FINAL_PREVIEW_REQUIRED";

export type GateDecision =
  | { allowed: true }
  | {
      allowed: false;
      code: GateBlockCode;
      message: string;
      suggestedFix: string;
    };

export interface GateTranscriptMessage {
  role: string;
  parts: Array<Record<string, unknown>>;
}

export function createEmptyGateState(): GateState {
  return {
    preview: null,
    highValuePreviewSeen: false,
    highValueConfirmed: false,
    finalOrderConfirmed: false,
  };
}

/** Resets all preview and confirmation state (called on any cart change). */
export function resetGate(state: GateState): GateState {
  state.preview = null;
  state.highValuePreviewSeen = false;
  state.highValueConfirmed = false;
  state.finalOrderConfirmed = false;
  return state;
}

/**
 * Records a successful cart mutation and resets the yes-gate so any earlier
 * preview or user confirmation is invalidated.
 */
export function recordCartChange(state: GateState): GateState {
  return resetGate(state);
}

/**
 * Records a successful preview_order call.
 * - If the cart version changed since an earlier preview, resets prior confirmations.
 * - For high-value orders (> ₹2,000), tracks the initial needs_confirmation preview
 *   and requires a separate user confirmation before allowing the final order.
 * - Always clears finalOrderConfirmed so the user must explicitly approve this preview.
 */
export function recordPreview(
  state: GateState,
  meta: Omit<PreviewGateMeta, "kind">
): GateState {
  const requiresHighValueConfirm =
    meta.totalPaise > HIGH_VALUE_THRESHOLD_PAISE;

  if (state.preview && state.preview.cartVersion !== meta.cartVersion) {
    resetGate(state);
  }

  state.preview = {
    cartVersion: meta.cartVersion,
    totalPaise: meta.totalPaise,
    needsConfirmation: meta.needsConfirmation,
    confirmationId: meta.confirmationId,
    requiresHighValueConfirm,
  };

  if (requiresHighValueConfirm) {
    if (meta.needsConfirmation || !meta.confirmationId) {
      state.highValuePreviewSeen = true;
      // Asking the high-value question again clears any prior approval.
      state.highValueConfirmed = false;
    }
    state.finalOrderConfirmed = false;
  } else {
    state.highValuePreviewSeen = false;
    state.highValueConfirmed = false;
    state.finalOrderConfirmed = false;
  }

  return state;
}

const DISALLOWED_PATTERNS: RegExp[] = [
  /\?/,
  /\b(no|not|nope|nah|nahi|mat|ruko|don't|dont|won't|wont|cancel|stop|wait|hold|never|pause|skip|abort)\b/,
  /\b(maybe|perhaps|possibly|probably|might|unsure|think|hmm+|uh+|um+|later|check)\b/,
  /\b(but|except|however|although|though|instead|unless|if|also|add|remove|delete|drop|swap|replace|change|edit|update|modify|make|more|less|fewer|extra|another|without|plus|only|actually|rather|address|qty|quantity|two|three|four|five|\d+)\b/,
];

const CLEAR_YES_EXACT = new Set([
  "yes",
  "yes please",
  "yes confirm",
  "yes confirmed",
  "yes go ahead",
  "yes place it",
  "yes place the order",
  "yes order it",
  "yes do it",
  "yes proceed",
  "yes approved",
  "yes sure",
  "yes ok",
  "yes okay",
  "yep",
  "yep please",
  "yep go ahead",
  "yep place it",
  "yeah",
  "yeah please",
  "yeah go ahead",
  "yeah place it",
  "yup",
  "yup place it",
  "haan",
  "han",
  "ha",
  "haanji",
  "haan ji",
  "haan please",
  "haan confirm",
  "haan place it",
  "haan place the order",
  "haan kar do",
  "haan order kar do",
  "kar do",
  "order kar do",
  "theek hai",
  "theek hai place it",
  "theek hai confirm",
  "theek hai kar do",
  "ok",
  "ok please",
  "ok confirm",
  "ok go ahead",
  "ok place it",
  "ok place the order",
  "ok order it",
  "ok do it",
  "ok proceed",
  "okay",
  "okay please",
  "okay confirm",
  "okay go ahead",
  "okay place it",
  "okay place the order",
  "okay order it",
  "okay do it",
  "okay proceed",
  "sure",
  "sure please",
  "sure confirm",
  "sure go ahead",
  "sure place it",
  "sure place the order",
  "confirm",
  "confirm it",
  "confirm order",
  "confirm the order",
  "confirmed",
  "please confirm",
  "place it",
  "place order",
  "place the order",
  "please place it",
  "please place the order",
  "order it",
  "order now",
  "go ahead",
  "go ahead and place it",
  "go ahead and order",
  "go ahead place it",
  "proceed",
  "do it",
  "approved",
  "looks good place it",
  "looks good confirm",
  "looks good go ahead",
  "sounds good place it",
  "sounds good confirm",
  "sounds good go ahead",
]);

function normalizeUserText(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll(/[’']/g, "'")
    .replaceAll(/[.,!;:"()[\]{}]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

/**
 * Returns true only for an unambiguous affirmative confirmation without
 * questions, hedging, negation, or modification clauses (e.g. "yes, but make it two").
 */
export function isClearYes(text: string): boolean {
  const lowered = text.toLowerCase().trim();
  if (!lowered) return false;
  for (const pattern of DISALLOWED_PATTERNS) {
    if (pattern.test(lowered)) return false;
  }
  const normalized = normalizeUserText(lowered);
  if (!normalized) return false;
  return CLEAR_YES_EXACT.has(normalized);
}

/**
 * Applies a new user reply (text or Confirm button click) to the gate state.
 * A yes only advances the stage currently waiting for confirmation.
 */
export function recordUserConfirmation(
  state: GateState,
  input: { text?: string; confirmClick?: ConfirmClick }
): GateState {
  if (!state.preview) {
    return state;
  }

  if (input.confirmClick) {
    if (input.confirmClick.type === "high_value") {
      if (state.preview.requiresHighValueConfirm && state.highValuePreviewSeen) {
        state.highValueConfirmed = true;
      }
      return state;
    }

    if (input.confirmClick.type === "order") {
      if (state.preview.requiresHighValueConfirm) {
        if (state.highValueConfirmed && !state.preview.needsConfirmation && state.preview.confirmationId) {
          state.finalOrderConfirmed = true;
        }
      } else if (!state.preview.needsConfirmation && state.preview.confirmationId) {
        state.finalOrderConfirmed = true;
      }
      return state;
    }
  }

  const text = input.text ?? "";
  if (!isClearYes(text)) {
    return state;
  }

  if (state.preview.requiresHighValueConfirm) {
    if (!state.highValueConfirmed) {
      if (state.highValuePreviewSeen) {
        state.highValueConfirmed = true;
      }
      return state;
    }
    if (!state.preview.needsConfirmation && state.preview.confirmationId) {
      state.finalOrderConfirmed = true;
    }
    return state;
  }

  if (!state.preview.needsConfirmation && state.preview.confirmationId) {
    state.finalOrderConfirmed = true;
  }
  return state;
}

function extractUserText(parts: Array<Record<string, unknown>>): string {
  const texts: string[] = [];
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string") {
      texts.push(part.text);
    }
  }
  return texts.join(" ").trim();
}

/**
 * Reconstructs the yes-gate state from the conversation transcript in order.
 * Only structured gateMeta emitted by server-side tool traces advances previews
 * or resets on cart edits.
 */
export function buildGateStateFromMessages(
  messages: GateTranscriptMessage[],
  latestConfirmClick?: ConfirmClick
): GateState {
  const state = createEmptyGateState();
  const lastIndex = messages.length - 1;

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.role === "assistant") {
      for (const part of msg.parts) {
        if (part.type !== "data-toolTrace") continue;
        const data = part.data as
          | { isError?: unknown; gateMeta?: ToolGateMeta }
          | undefined;
        if (!data || data.isError === true || !data.gateMeta) continue;
        if (data.gateMeta.kind === "cart_change") {
          recordCartChange(state);
        } else if (data.gateMeta.kind === "preview") {
          recordPreview(state, data.gateMeta);
        }
      }
      continue;
    }

    if (msg.role === "user") {
      const text = extractUserText(msg.parts);
      const isLast = i === lastIndex;
      recordUserConfirmation(state, {
        text,
        confirmClick: isLast ? latestConfirmClick : undefined,
      });
    }
  }

  return state;
}

/**
 * Extracts ToolGateMeta from an unwrapped MCP tool result for storage on trace
 * events and live state updates.
 */
export function extractGateMeta(
  toolName: string,
  unwrappedOutput: unknown,
  isError: boolean
): ToolGateMeta | undefined {
  if (isError || !unwrappedOutput || typeof unwrappedOutput !== "object") {
    return undefined;
  }

  const obj = unwrappedOutput as Record<string, unknown>;

  if (toolName === "add_to_cart") {
    const version =
      typeof obj.version === "number" && Number.isInteger(obj.version)
        ? obj.version
        : null;
    return { kind: "cart_change", cartVersion: version };
  }

  if (toolName === "preview_order") {
    if (
      typeof obj.cartVersion !== "number" ||
      !Number.isInteger(obj.cartVersion) ||
      typeof obj.totalPaise !== "number" ||
      !Number.isInteger(obj.totalPaise)
    ) {
      return undefined;
    }
    return {
      kind: "preview",
      cartVersion: obj.cartVersion,
      totalPaise: obj.totalPaise,
      needsConfirmation: obj.needs_confirmation === true,
      confirmationId:
        typeof obj.confirmationId === "string" && obj.confirmationId.length > 0
          ? obj.confirmationId
          : null,
    };
  }

  return undefined;
}

/**
 * Checks whether place_order is permitted right now.
 * If blocked, returns a structured reason telling the agent what to ask the user.
 */
export function evaluatePlaceOrderGate(
  state: GateState,
  options: { currentCartVersion: number | null }
): GateDecision {
  const preview = state.preview;
  if (!preview) {
    return {
      allowed: false,
      code: "PREVIEW_REQUIRED",
      message:
        "Cannot place the order yet: no order preview exists for the current cart.",
      suggestedFix:
        'Call preview_order first, show the user the items, total, and ETA, and ask "Shall I place it?".',
    };
  }

  if (
    options.currentCartVersion === null ||
    options.currentCartVersion !== preview.cartVersion
  ) {
    resetGate(state);
    return {
      allowed: false,
      code: "CART_CHANGED",
      message:
        "Cannot place the order because the cart has changed since the last preview.",
      suggestedFix:
        'Call preview_order again to show the updated items, total, and ETA, then ask "Shall I place it?".',
    };
  }

  if (preview.requiresHighValueConfirm && !state.highValueConfirmed) {
    return {
      allowed: false,
      code: "HIGH_VALUE_CONFIRMATION_REQUIRED",
      message:
        "Cannot place this high-value order (over ₹2,000) without separate explicit user confirmation.",
      suggestedFix:
        "Tell the user the total exceeds ₹2,000 and ask them to explicitly confirm the high-value order first.",
    };
  }

  if (preview.needsConfirmation || !preview.confirmationId) {
    return {
      allowed: false,
      code: "FINAL_PREVIEW_REQUIRED",
      message:
        "Cannot place the order yet: a final preview with a confirmationId is required.",
      suggestedFix:
        'Call preview_order (with confirm_high_value: true if over ₹2,000 and already approved), show the items, total, and ETA, and ask "Shall I place it?".',
    };
  }

  if (!state.finalOrderConfirmed) {
    return {
      allowed: false,
      code: "USER_CONFIRMATION_REQUIRED",
      message:
        "Cannot place the order yet: the user has not clearly confirmed after the latest preview.",
      suggestedFix:
        'Show the items, total, and ETA from preview_order and ask "Shall I place it?". Wait for a clear yes (or Confirm click) with no requested changes.',
    };
  }

  return { allowed: true };
}

/** Formats a blocked gate decision as a standard MCP error envelope for the model. */
export function toBlockedToolResult(
  decision: Exclude<GateDecision, { allowed: true }>
) {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          code: decision.code,
          message: decision.message,
          suggestedFix: decision.suggestedFix,
        }),
      },
    ],
  };
}
