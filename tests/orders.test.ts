import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { createAuthService } from "@/server/auth";
import { createCartService } from "@/server/cart";
import type { CatalogRepository } from "@/server/catalog-repo";
import {
  ORDER_ACCEPTED_AFTER_MS,
  ORDER_PREPARING_AFTER_MS,
  computeOrderStatus,
  createOrderService,
} from "@/server/order";
import {
  HIGH_VALUE_THRESHOLD_PAISE,
  PREVIEW_TTL_MS,
  createPreviewService,
} from "@/server/preview";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCartRepository } from "./helpers/memory-cart-repo";
import { createMemoryOrderRepository } from "./helpers/memory-order-repo";

const mockedAuthService = vi.hoisted(() => ({
  resolveAuth: vi.fn(),
  getProfile: vi.fn(),
}));

const mockedPreviewService = vi.hoisted(() => ({
  createPreview: vi.fn(),
}));

const mockedOrderService = vi.hoisted(() => ({
  placeOrder: vi.fn(),
  listOrders: vi.fn(),
  trackOrder: vi.fn(),
  cancelOrder: vi.fn(),
}));

vi.mock("@/server/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth")>();
  return {
    ...actual,
    getAuthService: () => mockedAuthService,
  };
});

vi.mock("@/server/preview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/preview")>();
  return {
    ...actual,
    getPreviewService: () => mockedPreviewService,
  };
});

vi.mock("@/server/order", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/order")>();
  return {
    ...actual,
    getOrderService: () => mockedOrderService,
  };
});

function makeRestaurant(overrides: Partial<RestaurantRow> = {}): RestaurantRow {
  return {
    id: "R001",
    name: "South Spice",
    city: "Bengaluru",
    cuisine: "South Indian",
    description: "Fresh South Indian food.",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.6,
    openHours: "10:00-23:00",
    openTimeMinutes: 10 * 60,
    closeTimeMinutes: 23 * 60,
    isOpen: true,
    priceBand: 2,
    ...overrides,
  };
}

function makeDish(overrides: Partial<DishRow> = {}): DishRow {
  return {
    id: "D0001",
    restaurantId: "R001",
    name: "Masala Dosa",
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 2,
    allergens: ["dairy"],
    pricePaise: 20000,
    prepMinutes: 10,
    rating: 4.5,
    ...overrides,
  };
}

async function setup() {
  let nowMs = Date.UTC(2026, 11, 22, 7, 0, 0); // 12:30 IST
  const nowFn = () => new Date(nowMs);

  const restaurants: RestaurantRow[] = [makeRestaurant()];
  const dishes: DishRow[] = [
    makeDish({ id: "D0001", pricePaise: 20000, prepMinutes: 10, allergens: ["dairy"] }),
    makeDish({ id: "D0002", name: "Exact 2000 Platter", pricePaise: 200000, prepMinutes: 15, allergens: [] }),
    makeDish({ id: "D0003", name: "One Paisa Extra", pricePaise: 1, prepMinutes: 5, allergens: [] }),
    makeDish({ id: "D0004", name: "Peanut Dosa", pricePaise: 15000, prepMinutes: 8, allergens: ["peanut"] }),
    makeDish({ id: "D0005", name: "Over 2000 Feast", pricePaise: 200001, prepMinutes: 15, allergens: [] }),
  ];

  const authRepo = createMemoryAuthRepository();
  const cartRepo = createMemoryCartRepository();
  const catalogRepo: CatalogRepository = {
    async listRestaurantsByCity(city) {
      const normalized = city.trim().toLowerCase();
      return restaurants
        .filter((r) => r.city.trim().toLowerCase() === normalized)
        .map((r) => ({ ...r }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
    async getRestaurantById(restaurantId) {
      const found = restaurants.find((r) => r.id === restaurantId);
      return found ? { ...found } : null;
    },
    async getDishById(dishId) {
      const found = dishes.find((d) => d.id === dishId);
      return found ? { ...found, allergens: [...found.allergens] } : null;
    },
    async listDishesByIds(dishIds) {
      const allowed = new Set(dishIds);
      return dishes
        .filter((d) => allowed.has(d.id))
        .map((d) => ({ ...d, allergens: [...d.allergens] }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
    async listDishesByRestaurantIds(restaurantIds) {
      const allowed = new Set(restaurantIds);
      return dishes
        .filter((d) => allowed.has(d.restaurantId))
        .map((d) => ({ ...d, allergens: [...d.allergens] }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
    async listDishesByRestaurantId(restaurantId) {
      return dishes
        .filter((d) => d.restaurantId === restaurantId)
        .map((d) => ({ ...d, allergens: [...d.allergens] }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
  };
  const orderRepo = createMemoryOrderRepository({
    authStore: authRepo.store,
    cartStore: cartRepo.store,
    getRestaurants: () => restaurants,
    getDishes: () => dishes,
  });

  const auth = createAuthService(authRepo.repo, nowFn);
  const cart = createCartService(cartRepo.repo, catalogRepo, auth, nowFn);
  const preview = createPreviewService(
    orderRepo.repo,
    cartRepo.repo,
    catalogRepo,
    auth,
    nowFn
  );
  const order = createOrderService(orderRepo.repo, nowFn);

  const alice = await auth.signup({
    email: "alice@example.com",
    password: "password123",
    name: "Alice",
    city: "Bengaluru",
    diet: "veg",
  });
  await auth.updateProfile(alice.user.id, {
    addressLabel: "12 MG Road, Bengaluru",
    lat: 12.9716,
    lng: 77.5946,
    budgetPaise: null,
  });

  const bob = await auth.signup({
    email: "bob@example.com",
    password: "password123",
    name: "Bob",
    city: "Bengaluru",
    diet: "veg",
  });
  await auth.updateProfile(bob.user.id, {
    addressLabel: "44 Indiranagar, Bengaluru",
    lat: 12.9716,
    lng: 77.5946,
    budgetPaise: null,
  });

  return {
    alice: alice.user,
    bob: bob.user,
    auth,
    cart,
    preview,
    order,
    orderStore: orderRepo.store,
    restaurants,
    dishes,
    advanceMs: (ms: number) => {
      nowMs += ms;
    },
    setTimeIso: (iso: string) => {
      nowMs = Date.parse(iso);
    },
  };
}

describe("preview & order lifecycle", () => {
  it("runs a full order, tracks timestamp-calculated statuses, and clears cart", async () => {
    const { alice, cart, preview, order, advanceMs } = await setup();

    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 2 });
    const p = await preview.createPreview(alice.id, {
      deliveryAddress: "99 Church St, Bengaluru",
    });

    expect(p.needs_confirmation).toBe(false);
    expect(p.confirmationId).toBeTruthy();
    expect(p.totalPaise).toBe(40000);
    expect(p.cartVersion).toBe(1);
    expect(p.deliveryAddress).toBe("99 Church St, Bengaluru");
    expect(p.etaMinutes).toBe(10);

    const placed = await order.placeOrder(alice.id, {
      confirmationId: p.confirmationId!,
    });
    expect(placed.status).toBe("PLACED");
    expect(placed.cancellable).toBe(true);
    expect(placed.totalPaise).toBe(40000);
    expect(placed.deliveryAddress).toBe("99 Church St, Bengaluru");
    expect(placed.items).toHaveLength(1);

    // Cart is cleared and version incremented
    const afterCart = await cart.getCart(alice.id);
    expect(afterCart.items).toEqual([]);
    expect(afterCart.version).toBe(2);

    // Status progresses purely from timestamps: PLACED > ACCEPTED > PREPARING > OUT_FOR_DELIVERY > DELIVERED
    advanceMs(ORDER_ACCEPTED_AFTER_MS);
    const accepted = await order.trackOrder(alice.id, placed.id);
    expect(accepted.status).toBe("ACCEPTED");
    expect(accepted.cancellable).toBe(true);

    advanceMs(ORDER_PREPARING_AFTER_MS - ORDER_ACCEPTED_AFTER_MS);
    const preparing = await order.trackOrder(alice.id, placed.id);
    expect(preparing.status).toBe("PREPARING");
    expect(preparing.cancellable).toBe(false);

    advanceMs(2 * 60 * 1000); // t = 5m (eta=10m -> outForDelivery at 5m)
    const out = await order.trackOrder(alice.id, placed.id);
    expect(out.status).toBe("OUT_FOR_DELIVERY");
    expect(out.cancellable).toBe(false);

    advanceMs(5 * 60 * 1000); // t = 10m -> delivered
    const delivered = await order.trackOrder(alice.id, placed.id);
    expect(delivered.status).toBe("DELIVERED");
    expect(delivered.cancellable).toBe(false);
    expect(computeOrderStatus({ ...delivered, status: "PLACED", createdAt: new Date(delivered.createdAt), cancelledAt: null }, new Date(Date.parse(delivered.createdAt) + 10 * 60 * 1000))).toBe("DELIVERED");
  });

  it("handles budget (request max_total vs profile budget) and high-value boundary (200000 vs 200001 paise)", async () => {
    const { alice, auth, cart, preview, order, orderStore } = await setup();
    expect(HIGH_VALUE_THRESHOLD_PAISE).toBe(200_000);

    // Profile budget enforcement when max_total omitted
    await auth.updateProfile(alice.id, { budgetPaise: 30000 });
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 2 }); // 40000
    await expect(preview.createPreview(alice.id, {})).rejects.toMatchObject({
      status: 400,
      code: "BUDGET_EXCEEDED",
    });

    // Request max_total overrides profile budget (looser)
    const okOverride = await preview.createPreview(alice.id, {
      max_total: 40000,
    });
    expect(okOverride.confirmationId).toBeTruthy();

    // Request max_total overrides profile budget (stricter)
    await auth.updateProfile(alice.id, { budgetPaise: null });
    await expect(
      preview.createPreview(alice.id, { max_total: 39999 })
    ).rejects.toMatchObject({ status: 400, code: "BUDGET_EXCEEDED" });

    // Exactly ₹2,000 (200000 paise) -> NO high-value confirmation required
    await cart.clearCart(alice.id);
    await cart.setItemQuantity(alice.id, { dishId: "D0002", quantity: 1 });
    const exact2000 = await preview.createPreview(alice.id, {});
    expect(exact2000.totalPaise).toBe(200_000);
    expect(exact2000.needs_confirmation).toBe(false);
    expect(exact2000.confirmationId).toBeTruthy();

    // Above ₹2,000 (200001 paise) without confirm_high_value -> needs_confirmation and NO id stored
    const previewsBefore = orderStore.previews.size;
    await cart.setItemQuantity(alice.id, { dishId: "D0003", quantity: 1 });
    const needsConfirm = await preview.createPreview(alice.id, {});
    expect(needsConfirm.totalPaise).toBe(200_001);
    expect(needsConfirm.needs_confirmation).toBe(true);
    expect(needsConfirm.confirmationId).toBeNull();
    expect(needsConfirm.expiresAt).toBeNull();
    expect(orderStore.previews.size).toBe(previewsBefore);

    // Explicitly passing confirm_high_value: false also returns no id
    const stillNeedsConfirm = await preview.createPreview(alice.id, {
      confirm_high_value: false,
    });
    expect(stillNeedsConfirm.needs_confirmation).toBe(true);
    expect(stillNeedsConfirm.confirmationId).toBeNull();
    expect(orderStore.previews.size).toBe(previewsBefore);

    // With confirm_high_value: true -> issues confirmation id and allows placing order
    const confirmed = await preview.createPreview(alice.id, {
      confirm_high_value: true,
    });
    expect(confirmed.totalPaise).toBe(200_001);
    expect(confirmed.needs_confirmation).toBe(false);
    expect(confirmed.confirmationId).toBeTruthy();

    const placed = await order.placeOrder(alice.id, {
      confirmationId: confirmed.confirmationId!,
    });
    expect(placed.totalPaise).toBe(200_001);
  });

  it("rejects expired id, reused id, and guarantees only one wins under two concurrent requests", async () => {
    const { alice, cart, preview, order, orderStore, advanceMs } = await setup();

    // Expired confirmation id
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    const pExp = await preview.createPreview(alice.id, {});
    advanceMs(PREVIEW_TTL_MS);
    await expect(
      order.placeOrder(alice.id, { confirmationId: pExp.confirmationId! })
    ).rejects.toMatchObject({ status: 409, code: "PREVIEW_EXPIRED" });
    expect(orderStore.orders.size).toBe(0);

    // Two concurrent requests at once with the same valid confirmation id
    const pRace = await preview.createPreview(alice.id, {});
    const [r1, r2] = await Promise.allSettled([
      order.placeOrder(alice.id, { confirmationId: pRace.confirmationId! }),
      order.placeOrder(alice.id, { confirmationId: pRace.confirmationId! }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: "PREVIEW_ALREADY_USED",
    });
    expect(orderStore.orders.size).toBe(1);

    // Reusing the same confirmation id later fails again
    await expect(
      order.placeOrder(alice.id, { confirmationId: pRace.confirmationId! })
    ).rejects.toMatchObject({ status: 409, code: "PREVIEW_ALREADY_USED" });
  });

  it("rejects another user's id, changed cart, closed restaurant, and profile safety change", async () => {
    const { alice, bob, auth, cart, preview, order, restaurants, orderStore } =
      await setup();

    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    const alicePreview = await preview.createPreview(alice.id, {});

    // Bob tries Alice's confirmation id -> 404 (Alice's preview stays usable)
    await cart.setItemQuantity(bob.id, { dishId: "D0001", quantity: 1 });
    await expect(
      order.placeOrder(bob.id, { confirmationId: alicePreview.confirmationId! })
    ).rejects.toMatchObject({ status: 404, code: "PREVIEW_NOT_FOUND" });

    // Changed cart invalidates Alice's preview
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 2 });
    await expect(
      order.placeOrder(alice.id, { confirmationId: alicePreview.confirmationId! })
    ).rejects.toMatchObject({ status: 409, code: "CART_CHANGED" });

    // Fresh preview, then restaurant closes before placeOrder
    const pClosed = await preview.createPreview(alice.id, {});
    restaurants[0]!.isOpen = false;
    await expect(
      order.placeOrder(alice.id, { confirmationId: pClosed.confirmationId! })
    ).rejects.toMatchObject({ status: 409, code: "RESTAURANT_CLOSED" });
    await expect(preview.createPreview(alice.id, {})).rejects.toMatchObject({
      status: 409,
      code: "RESTAURANT_CLOSED",
    });

    // Reopen restaurant, then user adds dairy allergy after preview
    restaurants[0]!.isOpen = true;
    const pAllergy = await preview.createPreview(alice.id, {});
    await auth.updateProfile(alice.id, { allergens: ["dairy"] });
    await expect(
      order.placeOrder(alice.id, { confirmationId: pAllergy.confirmationId! })
    ).rejects.toMatchObject({ status: 400, code: "UNSAFE_DISH" });
    expect(orderStore.orders.size).toBe(0);
  });

  it("allows cancel only when PLACED or ACCEPTED and isolates orders between users", async () => {
    const { alice, bob, cart, preview, order, advanceMs } = await setup();

    // Cancel when PLACED
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    const p1 = await preview.createPreview(alice.id, {});
    const o1 = await order.placeOrder(alice.id, { confirmationId: p1.confirmationId! });
    const c1 = await order.cancelOrder(alice.id, o1.id);
    expect(c1.status).toBe("CANCELLED");
    expect(c1.cancellable).toBe(false);
    expect(c1.timeline.cancelledAt).not.toBeNull();
    await expect(order.cancelOrder(alice.id, o1.id)).rejects.toMatchObject({
      status: 409,
      code: "ORDER_ALREADY_CANCELLED",
    });

    // Cancel when ACCEPTED
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    const p2 = await preview.createPreview(alice.id, {});
    const o2 = await order.placeOrder(alice.id, { confirmationId: p2.confirmationId! });
    advanceMs(ORDER_ACCEPTED_AFTER_MS);
    expect((await order.trackOrder(alice.id, o2.id)).status).toBe("ACCEPTED");
    const c2 = await order.cancelOrder(alice.id, o2.id);
    expect(c2.status).toBe("CANCELLED");

    // Cannot cancel when PREPARING
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    const p3 = await preview.createPreview(alice.id, {});
    const o3 = await order.placeOrder(alice.id, { confirmationId: p3.confirmationId! });

    // Bob cannot track or cancel Alice's order
    await expect(order.trackOrder(bob.id, o3.id)).rejects.toMatchObject({
      status: 404,
      code: "ORDER_NOT_FOUND",
    });
    await expect(order.cancelOrder(bob.id, o3.id)).rejects.toMatchObject({
      status: 404,
      code: "ORDER_NOT_FOUND",
    });

    advanceMs(ORDER_PREPARING_AFTER_MS);
    expect((await order.trackOrder(alice.id, o3.id)).status).toBe("PREPARING");
    await expect(order.cancelOrder(alice.id, o3.id)).rejects.toMatchObject({
      status: 409,
      code: "ORDER_NOT_CANCELLABLE",
    });
  });
});

describe("order REST routes (full flow through API handlers)", () => {
  beforeEach(() => {
    mockedAuthService.resolveAuth.mockReset();
    mockedPreviewService.createPreview.mockReset();
    mockedOrderService.placeOrder.mockReset();
    mockedOrderService.listOrders.mockReset();
    mockedOrderService.trackOrder.mockReset();
    mockedOrderService.cancelOrder.mockReset();
  });

  it("enforces auth and wires preview -> place -> list -> track -> cancel routes end to end", async () => {
    const ctx = await setup();
    const aliceAuth = {
      user: ctx.alice,
      authMethod: "token" as const,
    };
    mockedAuthService.resolveAuth.mockResolvedValue(aliceAuth);
    mockedPreviewService.createPreview.mockImplementation((uid, input) =>
      ctx.preview.createPreview(uid, input)
    );
    mockedOrderService.placeOrder.mockImplementation((uid, input) =>
      ctx.order.placeOrder(uid, input)
    );
    mockedOrderService.listOrders.mockImplementation((uid) =>
      ctx.order.listOrders(uid)
    );
    mockedOrderService.trackOrder.mockImplementation((uid, id) =>
      ctx.order.trackOrder(uid, id)
    );
    mockedOrderService.cancelOrder.mockImplementation((uid, id) =>
      ctx.order.cancelOrder(uid, id)
    );

    const previewRoute = await import("@/app/api/orders/preview/route");
    const ordersRoute = await import("@/app/api/orders/route");
    const orderByIdRoute = await import("@/app/api/orders/[id]/route");
    const cancelRoute = await import("@/app/api/orders/[id]/cancel/route");

    // Unauthenticated rejected
    mockedAuthService.resolveAuth.mockResolvedValueOnce(null);
    expect(
      (
        await previewRoute.POST(
          new Request("http://localhost/api/orders/preview", {
            method: "POST",
            body: JSON.stringify({}),
          })
        )
      ).status
    ).toBe(401);

    // Seed cart and run full order through REST handlers
    await ctx.cart.setItemQuantity(ctx.alice.id, { dishId: "D0001", quantity: 1 });

    const previewRes = await previewRoute.POST(
      new Request("http://localhost/api/orders/preview", {
        method: "POST",
        body: JSON.stringify({}),
      })
    );
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as { confirmationId: string };
    expect(previewBody.confirmationId).toBeTruthy();

    const placeRes = await ordersRoute.POST(
      new Request("http://localhost/api/orders", {
        method: "POST",
        body: JSON.stringify({ confirmationId: previewBody.confirmationId }),
      })
    );
    expect(placeRes.status).toBe(201);
    const placeBody = (await placeRes.json()) as { order: { id: string; status: string } };
    expect(placeBody.order.status).toBe("PLACED");

    const listRes = await ordersRoute.GET(new Request("http://localhost/api/orders"));
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { orders: Array<{ id: string }> };
    expect(listBody.orders).toHaveLength(1);

    const trackRes = await orderByIdRoute.GET(
      new Request(`http://localhost/api/orders/${placeBody.order.id}`),
      { params: Promise.resolve({ id: placeBody.order.id }) }
    );
    expect(trackRes.status).toBe(200);

    const cancelRes = await cancelRoute.POST(
      new Request(`http://localhost/api/orders/${placeBody.order.id}/cancel`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: placeBody.order.id }) }
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as { order: { status: string } };
    expect(cancelBody.order.status).toBe("CANCELLED");
  });
});
