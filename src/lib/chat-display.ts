/**
 * Client- and server-safe display helpers for the /chat UI and tool traces.
 */

export function formatRupeesFromPaise(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return rem === 0
    ? `${sign}₹${rupees}`
    : `${sign}₹${rupees}.${String(rem).padStart(2, "0")}`;
}

export interface PreviewCardData {
  cartVersion: number;
  restaurantName: string;
  deliveryAddress: string;
  items: Array<{
    dishId: string;
    name: string;
    quantity: number;
    lineTotalPaise: number;
  }>;
  totalPaise: number;
  etaMinutes: number;
  needsConfirmation: boolean;
  confirmationId: string | null;
  expiresAt: string | null;
}

export function extractPreviewCardData(
  toolName: string,
  unwrappedOutput: unknown,
  isError: boolean
): PreviewCardData | undefined {
  if (
    toolName !== "preview_order" ||
    isError ||
    !unwrappedOutput ||
    typeof unwrappedOutput !== "object"
  ) {
    return undefined;
  }

  const obj = unwrappedOutput as Record<string, unknown>;
  const restaurant = obj.restaurant as Record<string, unknown> | undefined;
  const rawItems = Array.isArray(obj.items) ? obj.items : null;

  if (
    typeof obj.cartVersion !== "number" ||
    typeof obj.totalPaise !== "number" ||
    typeof obj.etaMinutes !== "number" ||
    !restaurant ||
    typeof restaurant.name !== "string" ||
    !rawItems
  ) {
    return undefined;
  }

  const items: PreviewCardData["items"] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const it = item as Record<string, unknown>;
    if (
      typeof it.dishId !== "string" ||
      typeof it.name !== "string" ||
      typeof it.quantity !== "number" ||
      typeof it.lineTotalPaise !== "number"
    ) {
      continue;
    }
    items.push({
      dishId: it.dishId,
      name: it.name,
      quantity: it.quantity,
      lineTotalPaise: it.lineTotalPaise,
    });
  }

  return {
    cartVersion: obj.cartVersion,
    restaurantName: restaurant.name,
    deliveryAddress:
      typeof obj.deliveryAddress === "string" ? obj.deliveryAddress : "",
    items,
    totalPaise: obj.totalPaise,
    etaMinutes: obj.etaMinutes,
    needsConfirmation: obj.needs_confirmation === true,
    confirmationId:
      typeof obj.confirmationId === "string" && obj.confirmationId.length > 0
        ? obj.confirmationId
        : null,
    expiresAt: typeof obj.expiresAt === "string" ? obj.expiresAt : null,
  };
}

function readShortErrorMessage(raw: unknown): string {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as {
        message?: unknown;
        error?: { message?: unknown };
      };
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
      if (
        typeof parsed.error?.message === "string" &&
        parsed.error.message.trim()
      ) {
        return parsed.error.message.trim();
      }
    } catch {
      // Plain text error.
    }
    return raw.trim().slice(0, 120) || "failed";
  }
  if (raw && typeof raw === "object") {
    const obj = raw as { message?: unknown; error?: { message?: unknown } };
    if (typeof obj.message === "string" && obj.message.trim()) {
      return obj.message.trim().slice(0, 120);
    }
    if (typeof obj.error?.message === "string" && obj.error.message.trim()) {
      return obj.error.message.trim().slice(0, 120);
    }
  }
  return "failed";
}

function plural(count: number, singular: string, pluralWord?: string): string {
  return `${count} ${count === 1 ? singular : (pluralWord ?? `${singular}s`)}`;
}

const TOOL_VERBS: Record<string, string> = {
  search_restaurants: "searched restaurants",
  get_menu: "loaded menu",
  add_to_cart: "updated cart",
  view_cart: "viewed cart",
  preview_order: "previewed order",
  place_order: "placed order",
  track_order: "tracked order",
  cancel_order: "cancelled order",
};

export function extractOrderId(
  toolName: string,
  unwrappedOutput: unknown,
  isError: boolean
): string | undefined {
  if (
    toolName !== "place_order" ||
    isError ||
    !unwrappedOutput ||
    typeof unwrappedOutput !== "object"
  ) {
    return undefined;
  }
  const id = (unwrappedOutput as Record<string, unknown>).id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

export function formatOrderStatusLabel(status: string): string {
  return ORDER_STATUS_LABELS[status] ?? status;
}

/**
 * Formats a short, human-readable summary for a tool call trace line,
 * e.g. "searched restaurants → 6 results".
 */
export function formatToolSummary(
  toolName: string,
  unwrappedOutput: unknown,
  isError: boolean
): string {
  const label = TOOL_VERBS[toolName] ?? toolName.replaceAll("_", " ");
  if (isError) {
    return `${label} → ${readShortErrorMessage(unwrappedOutput)}`;
  }

  if (!unwrappedOutput || typeof unwrappedOutput !== "object") {
    return `${label} → done`;
  }

  const obj = unwrappedOutput as Record<string, unknown>;

  switch (toolName) {
    case "search_restaurants": {
      const results = Array.isArray(obj.results) ? obj.results.length : 0;
      const total = typeof obj.total === "number" ? obj.total : results;
      const countText =
        obj.truncated === true && total > results
          ? `${results} of ${total} results`
          : plural(results, "result");
      return `${label} → ${countText}`;
    }
    case "get_menu": {
      const restaurant = obj.restaurant as { name?: unknown } | undefined;
      const name =
        typeof restaurant?.name === "string" ? restaurant.name : "restaurant";
      const dishes = Array.isArray(obj.dishes) ? obj.dishes.length : 0;
      return `${label} → ${name} (${plural(dishes, "dish", "dishes")})`;
    }
    case "add_to_cart":
    case "view_cart": {
      const itemCount =
        typeof obj.itemCount === "number"
          ? obj.itemCount
          : Array.isArray(obj.items)
            ? obj.items.length
            : 0;
      if (itemCount === 0) {
        return `${label} → empty`;
      }
      const total =
        typeof obj.totalPaise === "number"
          ? formatRupeesFromPaise(obj.totalPaise)
          : "";
      return total
        ? `${label} → ${plural(itemCount, "item")} · ${total}`
        : `${label} → ${plural(itemCount, "item")}`;
    }
    case "preview_order": {
      const total =
        typeof obj.totalPaise === "number"
          ? formatRupeesFromPaise(obj.totalPaise)
          : "";
      const eta =
        typeof obj.etaMinutes === "number" ? `${obj.etaMinutes} min` : "";
      if (obj.needs_confirmation === true) {
        return `${label} → high-value confirm needed${total ? ` (${total})` : ""}`;
      }
      const parts = [total, eta].filter(Boolean);
      return parts.length > 0 ? `${label} → ${parts.join(" · ")}` : `${label} → ready`;
    }
    case "place_order": {
      const total =
        typeof obj.totalPaise === "number"
          ? formatRupeesFromPaise(obj.totalPaise)
          : "";
      const status = typeof obj.status === "string" ? obj.status : "PLACED";
      return total ? `${label} → ${total} · ${status}` : `${label} → ${status}`;
    }
    case "track_order":
    case "cancel_order": {
      const status = typeof obj.status === "string" ? obj.status : "done";
      return `${label} → ${status}`;
    }
    default:
      return `${label} → done`;
  }
}

/**
 * Turns API/network/stream errors into a short, readable message for users.
 */
export function formatReadableError(err: unknown): string {
  const raw =
    err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (!raw.trim()) {
    return "Something went wrong. Please try again.";
  }

  try {
    const parsed = JSON.parse(raw) as {
      message?: unknown;
      error?: { code?: unknown; message?: unknown } | string;
    };
    if (typeof parsed.error === "object" && parsed.error !== null) {
      if (parsed.error.code === "UNAUTHORIZED") {
        return "Your session expired. Please log in again.";
      }
      if (parsed.error.code === "LLM_NOT_CONFIGURED") {
        return "The AI model is not configured yet. Add LLM_API_KEY and LLM_MODEL to .env.";
      }
      if (typeof parsed.error.message === "string" && parsed.error.message.trim()) {
        return parsed.error.message.trim();
      }
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // Fall through to plain-text handling.
  }

  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    return "Could not reach the server. Check your connection and try again.";
  }

  return raw.trim();
}
