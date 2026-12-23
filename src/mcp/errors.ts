import type { CallToolResult } from "@modelcontextprotocol/server";
import { ZodError } from "zod";
import { formatZodError } from "@/lib/validation";
import { AppError } from "@/server/errors";

export type McpErrorPayload = {
  code: string;
  message: string;
  fix: string;
};

export type McpToolErrorResult = CallToolResult & {
  isError: true;
  structuredContent: McpErrorPayload;
};

const DEFAULT_FIX =
  "Check the error message, adjust your request or ask the user for guidance, and retry.";

export const ERROR_FIXES: Readonly<Record<string, string>> = {
  UNAUTHORIZED:
    "Pass a valid, non-expired Bearer token in the Authorization header.",
  INVALID_INPUT:
    "Check the tool input schema and retry with valid arguments.",
  INVALID_JSON: "Send valid JSON in the request body and retry.",
  UNSUPPORTED_CITY:
    "Use a supported city from the catalog and retry.",
  PROFILE_NOT_FOUND:
    "Ensure the authenticated user has a profile configured before retrying.",
  DISH_NOT_FOUND:
    "Search or fetch the restaurant menu again and use a valid dishId.",
  RESTAURANT_NOT_FOUND:
    "Search for restaurants in the user's city and use a valid restaurantId.",
  UNSAFE_DISH:
    "Remove this dish or choose a dish that matches the user's diet and allergen restrictions.",
  RESTAURANT_CLOSED:
    "Choose a restaurant that is currently open or try again during its opening hours.",
  DIFFERENT_RESTAURANT:
    "Clear the cart or remove items from the previous restaurant before adding items from a new one.",
  EMPTY_CART:
    "Add at least one safe dish from an open restaurant to the cart first.",
  ADDRESS_REQUIRED:
    "Ask the user for a delivery address before previewing or placing the order.",
  LOCATION_REQUIRED:
    "Set valid delivery coordinates (lat/lng) on the user's profile before retrying.",
  ITEM_UNAVAILABLE:
    "Remove the unavailable dish from the cart and pick an available alternative.",
  BUDGET_EXCEEDED:
    "Remove items, reduce quantities, or choose lower-priced dishes so the total fits within the budget.",
  CONFIRMATION_INVALID:
    "Run preview order again to obtain a valid confirmationId, then retry placing the order.",
  PREVIEW_NOT_FOUND:
    "Run preview order to create a valid confirmationId before placing the order.",
  PREVIEW_ALREADY_USED:
    "This confirmationId was already used or superseded. Run preview order again if you need a new order.",
  PREVIEW_EXPIRED:
    "This confirmationId has expired. Run preview order again to get a fresh confirmationId.",
  CART_CHANGED:
    "The cart or order details changed since the preview. Run preview order again and confirm with the user.",
  HIGH_VALUE_CONFIRMATION_REQUIRED:
    "This order exceeds 200000 paise (₹2000). Get explicit user confirmation and re-run preview_order with confirm_high_value: true before placing it.",
  ORDER_NOT_FOUND:
    "Check the user's orders and retry with a valid orderId.",
  ORDER_ALREADY_CANCELLED:
    "No action needed; this order is already cancelled.",
  ORDER_NOT_CANCELLABLE:
    "Inform the user that this order can no longer be cancelled in its current status.",
  INTERNAL_ERROR:
    "Retry the tool call once; if the error persists, inform the user.",
};

export function mcpError(
  code: string,
  message: string,
  fix?: string
): McpErrorPayload {
  return {
    code,
    message,
    fix: fix ?? ERROR_FIXES[code] ?? DEFAULT_FIX,
  };
}

export function formatMcpError(err: unknown): McpErrorPayload {
  if (err instanceof AppError) {
    return mcpError(err.code, err.message);
  }
  if (err instanceof ZodError) {
    return mcpError("INVALID_INPUT", formatZodError(err));
  }
  return mcpError("INTERNAL_ERROR", "An unexpected error occurred.");
}

export function mcpErrorResult(
  code: string,
  message: string,
  fix?: string
): McpToolErrorResult {
  const payload = mcpError(code, message, fix);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function toMcpErrorResult(err: unknown): McpToolErrorResult {
  const payload = formatMcpError(err);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}
