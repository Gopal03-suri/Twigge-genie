import { describe, expect, it } from "vitest";
import {
  extractOrderId,
  extractPreviewCardData,
  formatOrderStatusLabel,
  formatReadableError,
  formatRupeesFromPaise,
  formatToolSummary,
} from "@/lib/chat-display";

describe("chat-display helpers", () => {
  it("formats paise as rupees accurately", () => {
    expect(formatRupeesFromPaise(15000)).toBe("₹150");
    expect(formatRupeesFromPaise(15050)).toBe("₹150.50");
    expect(formatRupeesFromPaise(0)).toBe("₹0");
  });

  it("formats short readable tool summaries", () => {
    expect(
      formatToolSummary(
        "search_restaurants",
        { results: [{}, {}, {}, {}, {}, {}], total: 6, truncated: false },
        false
      )
    ).toBe("searched restaurants → 6 results");

    expect(
      formatToolSummary(
        "search_restaurants",
        { results: [{}], total: 1, truncated: false },
        false
      )
    ).toBe("searched restaurants → 1 result");

    expect(
      formatToolSummary(
        "get_menu",
        { restaurant: { name: "MTR Kitchen" }, dishes: [{}, {}, {}] },
        false
      )
    ).toBe("loaded menu → MTR Kitchen (3 dishes)");

    expect(
      formatToolSummary(
        "add_to_cart",
        { itemCount: 2, totalPaise: 30000 },
        false
      )
    ).toBe("updated cart → 2 items · ₹300");

    expect(
      formatToolSummary("view_cart", { itemCount: 0, totalPaise: 0 }, false)
    ).toBe("viewed cart → empty");

    expect(
      formatToolSummary(
        "preview_order",
        { totalPaise: 15000, etaMinutes: 22, needs_confirmation: false },
        false
      )
    ).toBe("previewed order → ₹150 · 22 min");

    expect(
      formatToolSummary(
        "preview_order",
        { totalPaise: 250000, etaMinutes: 30, needs_confirmation: true },
        false
      )
    ).toBe("previewed order → high-value confirm needed (₹2500)");

    expect(
      formatToolSummary(
        "place_order",
        JSON.stringify({ code: "PREVIEW_REQUIRED", message: "Call preview_order first." }),
        true
      )
    ).toBe("placed order → Call preview_order first.");
  });

  it("extracts preview card data from preview_order output", () => {
    const data = extractPreviewCardData(
      "preview_order",
      {
        cartVersion: 2,
        restaurant: { name: "MTR Kitchen" },
        deliveryAddress: "Indiranagar",
        items: [
          {
            dishId: "d_dosa",
            name: "Masala Dosa",
            quantity: 2,
            lineTotalPaise: 30000,
          },
        ],
        totalPaise: 30000,
        etaMinutes: 24,
        needs_confirmation: false,
        confirmationId: "cid-123",
        expiresAt: "2026-12-24T17:00:00.000Z",
      },
      false
    );

    expect(data).toEqual({
      cartVersion: 2,
      restaurantName: "MTR Kitchen",
      deliveryAddress: "Indiranagar",
      items: [
        {
          dishId: "d_dosa",
          name: "Masala Dosa",
          quantity: 2,
          lineTotalPaise: 30000,
        },
      ],
      totalPaise: 30000,
      etaMinutes: 24,
      needsConfirmation: false,
      confirmationId: "cid-123",
      expiresAt: "2026-12-24T17:00:00.000Z",
    });

    expect(extractPreviewCardData("add_to_cart", {}, false)).toBeUndefined();
    expect(extractPreviewCardData("preview_order", {}, true)).toBeUndefined();
  });

  it("turns API and network errors into readable messages", () => {
    expect(
      formatReadableError(
        new Error(
          JSON.stringify({
            error: { code: "UNAUTHORIZED", message: "Authentication required" },
          })
        )
      )
    ).toBe("Your session expired. Please log in again.");

    expect(
      formatReadableError(
        new Error(
          JSON.stringify({
            error: {
              code: "LLM_NOT_CONFIGURED",
              message: "LLM_API_KEY is missing.",
            },
          })
        )
      )
    ).toBe(
      "The AI model is not configured yet. Add LLM_API_KEY and LLM_MODEL to .env."
    );

    expect(formatReadableError(new TypeError("Failed to fetch"))).toBe(
      "Could not reach the server. Check your connection and try again."
    );
  });

  it("extracts placed order id and formats status labels", () => {
    expect(extractOrderId("place_order", { id: "ord-123" }, false)).toBe(
      "ord-123"
    );
    expect(extractOrderId("place_order", { id: "ord-123" }, true)).toBeUndefined();
    expect(extractOrderId("preview_order", { id: "ord-123" }, false)).toBeUndefined();
    expect(formatOrderStatusLabel("OUT_FOR_DELIVERY")).toBe("Out for delivery");
    expect(formatOrderStatusLabel("DELIVERED")).toBe("Delivered");
  });
});
