import { describe, expect, it, vi } from "vitest";
import { GET as orderStreamGet } from "@/app/api/orders/[id]/stream/route";
import type { DishRow, RestaurantRow } from "@/db/schema";
import * as authModule from "@/server/auth";
import { createAuthService } from "@/server/auth";
import { createCartService } from "@/server/cart";
import { AppError } from "@/server/errors";
import { createOrderService } from "@/server/order";
import { createOrderStatusStreamResponse } from "@/server/order-stream";
import { createPreviewService } from "@/server/preview";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCartRepository } from "./helpers/memory-cart-repo";
import { createMemoryCatalogRepository } from "./helpers/memory-catalog-repo";
import { createMemoryOrderRepository } from "./helpers/memory-order-repo";

const BASE_NOW = new Date("2026-12-23T07:00:00.000Z");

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
];

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const out: Array<{ event: string; data: unknown }> = [];
  for (const block of raw.split("\n\n")) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith(":"));
    const eventLine = lines.find((l) => l.startsWith("event:"));
    const dataLine = lines.find((l) => l.startsWith("data:"));
    if (!eventLine || !dataLine) continue;
    out.push({
      event: eventLine.slice(6).trim(),
      data: JSON.parse(dataLine.slice(5).trim()),
    });
  }
  return out;
}

function setupHarness(initialTime = BASE_NOW) {
  let clock = new Date(initialTime);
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
  const cartService = createCartService(
    cartMem.repo,
    catalogRepo,
    authService,
    () => clock
  );
  const previewService = createPreviewService(
    orderMem.repo,
    cartMem.repo,
    catalogRepo,
    authService,
    () => clock
  );
  const orderService = createOrderService(orderMem.repo, () => clock);

  return {
    authService,
    cartService,
    previewService,
    orderService,
    setTime: (d: Date) => {
      clock = d;
    },
  };
}

describe("order status SSE stream", () => {
  it("GET /api/orders/[id]/stream returns 401 when unauthenticated", async () => {
    const { authService } = setupHarness();
    const spy = vi
      .spyOn(authModule, "getAuthService")
      .mockReturnValue(authService);
    try {
      const res = await orderStreamGet(
        new Request("http://localhost:3000/api/orders/00000000-0000-4000-8000-000000000001/stream"),
        { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) }
      );
      expect(res.status).toBe(401);
    } finally {
      spy.mockRestore();
    }
  });

  it("blocks streaming another user's order with 404", async () => {
    const { authService, cartService, previewService, orderService } =
      setupHarness();
    const { user: owner } = await authService.signup({
      email: "owner@example.com",
      password: "password123",
      name: "Owner",
      city: "Bengaluru",
      diet: "veg",
    });
    const { user: intruder } = await authService.signup({
      email: "other@example.com",
      password: "password123",
      name: "Other",
      city: "Bengaluru",
      diet: "veg",
    });

    await cartService.setItemQuantity(owner.id, { dishId: "d_dosa", quantity: 1 });
    const preview = await previewService.createPreview(owner.id, {});
    const order = await orderService.placeOrder(owner.id, {
      confirmationId: preview.confirmationId,
    });

    await expect(
      createOrderStatusStreamResponse({
        userId: intruder.id,
        orderId: order.id,
        orderService,
      })
    ).rejects.toMatchObject<Partial<AppError>>({
      status: 404,
      code: "ORDER_NOT_FOUND",
    });
  });

  it("streams status changes until DELIVERED and closes cleanly", async () => {
    const { authService, cartService, previewService, orderService, setTime } =
      setupHarness();
    const { user } = await authService.signup({
      email: "sse@example.com",
      password: "password123",
      name: "SSE User",
      city: "Bengaluru",
      diet: "veg",
    });

    await cartService.setItemQuantity(user.id, { dishId: "d_dosa", quantity: 1 });
    const preview = await previewService.createPreview(user.id, {});
    const order = await orderService.placeOrder(user.id, {
      confirmationId: preview.confirmationId,
    });

    let polls = 0;
    const wrappedOrderService = {
      async trackOrder(userId: string, orderId: string) {
        polls += 1;
        if (polls === 2) {
          // +90s -> ACCEPTED
          setTime(new Date(BASE_NOW.getTime() + 90_000));
        } else if (polls >= 3) {
          // +30m -> DELIVERED
          setTime(new Date(BASE_NOW.getTime() + 30 * 60_000));
        }
        return orderService.trackOrder(userId, orderId);
      },
    };

    const res = await createOrderStatusStreamResponse({
      userId: user.id,
      orderId: order.id,
      orderService: wrappedOrderService,
      pollIntervalMs: 10,
      maxDurationMs: 2_000,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");

    const raw = await res.text();
    expect(raw).toContain("retry: 2000");
    const events = parseSseEvents(raw);
    const statuses = events
      .filter((e) => e.event === "status")
      .map((e) => (e.data as { status: string }).status);

    expect(statuses).toEqual(["PLACED", "ACCEPTED", "DELIVERED"]);
  });

  it("emits timeout event with reconnect hint when maxDurationMs elapses", async () => {
    const { authService, cartService, previewService, orderService } =
      setupHarness();
    const { user } = await authService.signup({
      email: "timeout@example.com",
      password: "password123",
      name: "Timeout User",
      city: "Bengaluru",
      diet: "veg",
    });

    await cartService.setItemQuantity(user.id, { dishId: "d_dosa", quantity: 1 });
    const preview = await previewService.createPreview(user.id, {});
    const order = await orderService.placeOrder(user.id, {
      confirmationId: preview.confirmationId,
    });

    const res = await createOrderStatusStreamResponse({
      userId: user.id,
      orderId: order.id,
      orderService,
      pollIntervalMs: 25,
      maxDurationMs: 40,
    });

    const events = parseSseEvents(await res.text());
    expect(events[0]?.event).toBe("status");
    expect((events[0]?.data as { status: string }).status).toBe("PLACED");

    const last = events[events.length - 1];
    expect(last?.event).toBe("timeout");
    expect(last?.data).toEqual({ reconnect: true, orderId: order.id });
  });
});
