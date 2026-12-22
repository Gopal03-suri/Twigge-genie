import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { MAX_CART_ITEM_QUANTITY } from "@/lib/validation";
import { createAuthService } from "@/server/auth";
import { createCartService } from "@/server/cart";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCartRepository } from "./helpers/memory-cart-repo";
import { createMemoryCatalogRepository } from "./helpers/memory-catalog-repo";

const mockedAuthService = vi.hoisted(() => ({
  resolveAuth: vi.fn(),
  getProfile: vi.fn(),
}));

const mockedCartService = vi.hoisted(() => ({
  getCart: vi.fn(),
  setItemQuantity: vi.fn(),
  clearCart: vi.fn(),
}));

vi.mock("@/server/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth")>();
  return {
    ...actual,
    getAuthService: () => mockedAuthService,
  };
});

vi.mock("@/server/cart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/cart")>();
  return {
    ...actual,
    getCartService: () => mockedCartService,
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
    name: "Plain Dosa",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 1,
    allergens: [],
    pricePaise: 15000,
    prepMinutes: 10,
    rating: 4.5,
    ...overrides,
  };
}

describe("cartService", () => {
  const restaurants: RestaurantRow[] = [
    makeRestaurant({ id: "R001", lat: 12.9716, lng: 77.5946 }),
    makeRestaurant({
      id: "R002",
      name: "North Flavors",
      cuisine: "North Indian",
      lat: 12.9816,
      lng: 77.6046,
    }),
    makeRestaurant({
      id: "R003",
      name: "Closed Kitchen",
      isOpen: false,
    }),
    makeRestaurant({
      id: "R004",
      name: "Night Owl",
      openHours: "18:00-02:00",
      openTimeMinutes: 18 * 60,
      closeTimeMinutes: 2 * 60,
      isOpen: true,
    }),
  ];

  const dishes: DishRow[] = [
    makeDish({
      id: "D0001",
      restaurantId: "R001",
      name: "Jain Dosa",
      vegType: "veg",
      jainFriendly: true,
      pricePaise: 15000,
      prepMinutes: 10,
    }),
    makeDish({
      id: "D0002",
      restaurantId: "R001",
      name: "Masala Dosa",
      vegType: "veg",
      jainFriendly: false,
      allergens: ["dairy"],
      pricePaise: 20000,
      prepMinutes: 18,
    }),
    makeDish({
      id: "D0003",
      restaurantId: "R001",
      name: "Peanut Idli",
      vegType: "veg",
      jainFriendly: true,
      allergens: ["peanut"],
      pricePaise: 12000,
      prepMinutes: 8,
    }),
    makeDish({
      id: "D0004",
      restaurantId: "R001",
      name: "Chicken Dosa",
      vegType: "nonveg",
      jainFriendly: false,
      pricePaise: 26000,
      prepMinutes: 15,
    }),
    {
      ...makeDish({
        id: "D0005",
        restaurantId: "R001",
        name: "Corrupted Dish",
      }),
      allergens: null as unknown as string[],
    },
    makeDish({
      id: "D0006",
      restaurantId: "R002",
      name: "Dal Fry",
      vegType: "veg",
      jainFriendly: true,
      pricePaise: 22000,
      prepMinutes: 14,
    }),
    makeDish({
      id: "D0007",
      restaurantId: "R003",
      name: "Closed Dosa",
      vegType: "veg",
      jainFriendly: true,
      pricePaise: 10000,
      prepMinutes: 5,
    }),
    makeDish({
      id: "D0008",
      restaurantId: "R004",
      name: "Night Noodles",
      vegType: "veg",
      jainFriendly: true,
      pricePaise: 19000,
      prepMinutes: 12,
    }),
  ];

  async function setup(clockIso = "2026-12-22T07:00:00Z") {
    let now = new Date(clockIso); // default 12:30 IST
    const authRepo = createMemoryAuthRepository();
    const auth = createAuthService(authRepo.repo, () => now);
    const cartRepo = createMemoryCartRepository();
    const catalogRepo = createMemoryCatalogRepository(restaurants, dishes);
    const cart = createCartService(cartRepo.repo, catalogRepo, auth, () => now);

    const alice = await auth.signup({
      email: "alice@example.com",
      password: "password123",
      name: "Alice",
      city: "Bengaluru",
      diet: "veg",
    });
    await auth.updateProfile(alice.user.id, {
      allergens: ["peanut"],
      lat: 12.9716,
      lng: 77.5946,
      budgetPaise: 40000,
    });

    const bob = await auth.signup({
      email: "bob@example.com",
      password: "password123",
      name: "Bob",
      city: "Bengaluru",
      diet: "nonveg",
    });
    await auth.updateProfile(bob.user.id, {
      allergens: [],
      lat: 12.9816,
      lng: 77.6046,
      budgetPaise: null,
    });

    return {
      alice: alice.user,
      bob: bob.user,
      auth,
      cart,
      cartStore: cartRepo.store,
      setClock: (iso: string) => {
        now = new Date(iso);
      },
    };
  }

  it("supports view, add, update, remove (0), clear, and raises version on every change", async () => {
    const { alice, cart, cartStore } = await setup();

    // Empty initially
    const empty = await cart.getCart(alice.id);
    expect(empty.version).toBe(0);
    expect(empty.items).toEqual([]);
    expect(empty.totalPaise).toBe(0);
    expect(empty.etaMinutes).toBeNull();
    expect(empty.warnings).toEqual([]);
    expect(empty.timezone).toBe("Asia/Kolkata");

    // First add creates single cart with version 1
    const v1 = await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 2 });
    expect(v1.version).toBe(1);
    expect(v1.restaurant?.id).toBe("R001");
    expect(v1.itemCount).toBe(2);
    expect(v1.subtotalPaise).toBe(30000);
    expect(v1.totalPaise).toBe(30000);
    expect(v1.prepMinutes).toBe(10);
    expect(v1.travelMinutes).toBe(0);
    expect(v1.etaMinutes).toBe(10);
    expect(v1.warnings).toEqual([]);

    // Same quantity is a no-op (version stays 1)
    const noop = await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 2 });
    expect(noop.version).toBe(1);

    // Second dish raises version to 2, uses max prepMinutes, and triggers OVER_BUDGET warning
    const v2 = await cart.setItemQuantity(alice.id, { dishId: "D0002", quantity: 1 });
    expect(v2.version).toBe(2);
    expect(v2.itemCount).toBe(3);
    expect(v2.totalPaise).toBe(50000);
    expect(v2.prepMinutes).toBe(18);
    expect(v2.etaMinutes).toBe(18);
    expect(v2.warnings.map((w) => w.code)).toContain("OVER_BUDGET");

    // Updating quantity raises version to 3
    const v3 = await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    expect(v3.version).toBe(3);
    expect(v3.totalPaise).toBe(35000);
    expect(v3.warnings).toEqual([]);

    // Removing absent item does not raise version
    const removeMissing = await cart.setItemQuantity(alice.id, {
      dishId: "D9999",
      quantity: 0,
    });
    expect(removeMissing.version).toBe(3);

    // Setting quantity 0 removes item and raises version to 4
    const v4 = await cart.setItemQuantity(alice.id, { dishId: "D0002", quantity: 0 });
    expect(v4.version).toBe(4);
    expect(v4.items.map((i) => i.dishId)).toEqual(["D0001"]);
    expect(v4.totalPaise).toBe(15000);

    // Removing last item empties cart, clears restaurantId, raises version to 5
    const v5 = await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 0 });
    expect(v5.version).toBe(5);
    expect(v5.restaurant).toBeNull();
    expect(v5.items).toEqual([]);

    // Can now add from R002; still only one active cart row for Alice; version rises to 6
    const v6 = await cart.setItemQuantity(alice.id, { dishId: "D0006", quantity: 1 });
    expect(v6.version).toBe(6);
    expect(v6.restaurant?.id).toBe("R002");
    expect(v6.distanceKm).toBeGreaterThan(1);
    expect(v6.travelMinutes).toBeGreaterThan(0);
    expect(v6.etaMinutes).toBe(v6.prepMinutes! + v6.travelMinutes!);
    expect(cartStore.cartsByUser.size).toBe(1);

    // Clear cart raises version to 7
    const cleared = await cart.clearCart(alice.id);
    expect(cleared.version).toBe(7);
    expect(cleared.items).toEqual([]);
    expect(cleared.restaurant).toBeNull();
  });

  it("rejects unsafe dishes, closed restaurants, second restaurant, and invalid quantities", async () => {
    const { alice, cart } = await setup();

    // Unsafe: allergen conflict
    await expect(
      cart.setItemQuantity(alice.id, { dishId: "D0003", quantity: 1 })
    ).rejects.toMatchObject({ status: 400, code: "UNSAFE_DISH" });

    // Unsafe: diet mismatch
    await expect(
      cart.setItemQuantity(alice.id, { dishId: "D0004", quantity: 1 })
    ).rejects.toMatchObject({ status: 400, code: "UNSAFE_DISH" });

    // Unsafe: unknown/corrupted allergens
    await expect(
      cart.setItemQuantity(alice.id, { dishId: "D0005", quantity: 1 })
    ).rejects.toMatchObject({ status: 400, code: "UNSAFE_DISH" });

    // Closed: isOpen=false
    await expect(
      cart.setItemQuantity(alice.id, { dishId: "D0007", quantity: 1 })
    ).rejects.toMatchObject({ status: 409, code: "RESTAURANT_CLOSED" });

    // Closed: outside Asia/Kolkata opening hours (12:30 IST, R004 opens at 18:00 IST)
    await expect(
      cart.setItemQuantity(alice.id, { dishId: "D0008", quantity: 1 })
    ).rejects.toMatchObject({ status: 409, code: "RESTAURANT_CLOSED" });

    // Invalid quantities
    for (const badQty of [-1, 1.5, Number.NaN, "2", MAX_CART_ITEM_QUANTITY + 1, null]) {
      await expect(
        cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: badQty })
      ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
    }

    // Missing dish
    await expect(
      cart.setItemQuantity(alice.id, { dishId: "D9999", quantity: 1 })
    ).rejects.toMatchObject({ status: 404, code: "DISH_NOT_FOUND" });

    // Second restaurant conflict
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    await expect(
      cart.setItemQuantity(alice.id, { dishId: "D0006", quantity: 1 })
    ).rejects.toMatchObject({ status: 409, code: "DIFFERENT_RESTAURANT" });
  });

  it("emits warnings when restaurant closes, profile changes, or location is missing, and still allows removal", async () => {
    const { alice, auth, cart, setClock } = await setup();

    await cart.setItemQuantity(alice.id, { dishId: "D0002", quantity: 1 });

    // Restaurant closes (18:00 UTC = 23:30 IST), profile switches to jain, location removed.
    setClock("2026-12-22T18:00:00Z");
    await auth.updateProfile(alice.id, {
      diet: "jain",
      lat: null,
      lng: null,
    });

    const view = await cart.getCart(alice.id);
    const codes = view.warnings.map((w) => w.code);
    expect(codes).toContain("RESTAURANT_CLOSED");
    expect(codes).toContain("UNSAFE_ITEM");
    expect(codes).toContain("MISSING_LOCATION");
    expect(view.items[0]?.safe).toBe(false);
    expect(view.etaMinutes).toBeNull();

    // Removing the now-unsafe item from the now-closed restaurant is still allowed.
    const removed = await cart.setItemQuantity(alice.id, {
      dishId: "D0002",
      quantity: 0,
    });
    expect(removed.items).toEqual([]);
    expect(removed.version).toBe(2);
  });

  it("isolates two users completely and ignores spoofed user_id/price/restaurant fields", async () => {
    const { alice, bob, cart } = await setup();

    // Alice adds veg dosa from R001; attempts to spoof Bob's user_id and pricePaise.
    const aliceCart = await cart.setItemQuantity(alice.id, {
      dishId: "D0001",
      quantity: 1,
      user_id: bob.id,
      userId: bob.id,
      pricePaise: 1,
      restaurantId: "R002",
    });
    expect(aliceCart.items[0]?.unitPricePaise).toBe(15000);
    expect(aliceCart.restaurant?.id).toBe("R001");

    // Bob's cart is still completely empty.
    const bobInitial = await cart.getCart(bob.id);
    expect(bobInitial.items).toEqual([]);
    expect(bobInitial.version).toBe(0);

    // Bob adds a nonveg dish from R001 (allowed for Bob, unsafe for Alice) and updates separately.
    const bobCart1 = await cart.setItemQuantity(bob.id, {
      dishId: "D0004",
      quantity: 2,
    });
    expect(bobCart1.version).toBe(1);
    expect(bobCart1.totalPaise).toBe(52000);

    // Alice clearing her cart does not touch Bob's cart.
    await cart.clearCart(alice.id);
    const bobAfterAliceClear = await cart.getCart(bob.id);
    expect(bobAfterAliceClear.items.map((i) => i.dishId)).toEqual(["D0004"]);
    expect(bobAfterAliceClear.totalPaise).toBe(52000);
    expect(bobAfterAliceClear.version).toBe(1);

    // Bob can hold a cart at R002 after clearing while Alice holds R001.
    await cart.clearCart(bob.id);
    await cart.setItemQuantity(alice.id, { dishId: "D0001", quantity: 1 });
    const bobR2 = await cart.setItemQuantity(bob.id, { dishId: "D0006", quantity: 1 });
    const aliceCheck = await cart.getCart(alice.id);
    expect(aliceCheck.restaurant?.id).toBe("R001");
    expect(bobR2.restaurant?.id).toBe("R002");
  });
});

describe("cart REST routes", () => {
  beforeEach(() => {
    mockedAuthService.resolveAuth.mockReset();
    mockedCartService.getCart.mockReset();
    mockedCartService.setItemQuantity.mockReset();
    mockedCartService.clearCart.mockReset();
  });

  const authedCtx = {
    user: { id: "user-1", email: "u@example.com", name: "User", createdAt: new Date() },
    authMethod: "token" as const,
  };

  it("GET and DELETE /api/cart enforce auth and delegate to cartService", async () => {
    const { GET, DELETE } = await import("@/app/api/cart/route");

    mockedAuthService.resolveAuth.mockResolvedValueOnce(null);
    expect((await GET(new Request("http://localhost/api/cart"))).status).toBe(401);

    mockedAuthService.resolveAuth.mockResolvedValueOnce(null);
    expect(
      (await DELETE(new Request("http://localhost/api/cart", { method: "DELETE" }))).status
    ).toBe(401);

    mockedAuthService.resolveAuth.mockResolvedValueOnce(authedCtx);
    mockedCartService.getCart.mockResolvedValueOnce({ version: 1, items: [] });
    const getRes = await GET(new Request("http://localhost/api/cart"));
    expect(getRes.status).toBe(200);
    expect(mockedCartService.getCart).toHaveBeenCalledWith("user-1");

    mockedAuthService.resolveAuth.mockResolvedValueOnce(authedCtx);
    mockedCartService.clearCart.mockResolvedValueOnce({ version: 2, items: [] });
    const delRes = await DELETE(
      new Request("http://localhost/api/cart", { method: "DELETE" })
    );
    expect(delRes.status).toBe(200);
    expect(mockedCartService.clearCart).toHaveBeenCalledWith("user-1");
  });

  it("POST /api/cart/items and PUT/DELETE /api/cart/items/[dishId] enforce auth and path dishId", async () => {
    const { POST } = await import("@/app/api/cart/items/route");
    const { PUT, DELETE } = await import("@/app/api/cart/items/[dishId]/route");

    mockedAuthService.resolveAuth.mockResolvedValueOnce(null);
    expect(
      (
        await POST(
          new Request("http://localhost/api/cart/items", {
            method: "POST",
            body: JSON.stringify({ dishId: "D0001", quantity: 1 }),
          })
        )
      ).status
    ).toBe(401);

    mockedAuthService.resolveAuth.mockResolvedValueOnce(authedCtx);
    mockedCartService.setItemQuantity.mockResolvedValueOnce({ version: 1, items: [] });
    const postRes = await POST(
      new Request("http://localhost/api/cart/items", {
        method: "POST",
        body: JSON.stringify({ dishId: "D0001", quantity: 2, user_id: "spoofed" }),
      })
    );
    expect(postRes.status).toBe(200);
    expect(mockedCartService.setItemQuantity).toHaveBeenCalledWith("user-1", {
      dishId: "D0001",
      quantity: 2,
      user_id: "spoofed",
    });

    // PUT validates quantity and always uses path dishId over body dishId.
    mockedAuthService.resolveAuth.mockResolvedValueOnce(authedCtx);
    const badPut = await PUT(
      new Request("http://localhost/api/cart/items/D0001", {
        method: "PUT",
        body: JSON.stringify({ quantity: -3 }),
      }),
      { params: Promise.resolve({ dishId: "D0001" }) }
    );
    expect(badPut.status).toBe(400);

    mockedAuthService.resolveAuth.mockResolvedValueOnce(authedCtx);
    mockedCartService.setItemQuantity.mockResolvedValueOnce({ version: 2, items: [] });
    const putRes = await PUT(
      new Request("http://localhost/api/cart/items/D0001", {
        method: "PUT",
        body: JSON.stringify({ dishId: "D9999", quantity: 3 }),
      }),
      { params: Promise.resolve({ dishId: "D0001" }) }
    );
    expect(putRes.status).toBe(200);
    expect(mockedCartService.setItemQuantity).toHaveBeenCalledWith("user-1", {
      dishId: "D0001",
      quantity: 3,
    });

    mockedAuthService.resolveAuth.mockResolvedValueOnce(authedCtx);
    mockedCartService.setItemQuantity.mockResolvedValueOnce({ version: 3, items: [] });
    const delItemRes = await DELETE(
      new Request("http://localhost/api/cart/items/D0001", { method: "DELETE" }),
      { params: Promise.resolve({ dishId: "D0001" }) }
    );
    expect(delItemRes.status).toBe(200);
    expect(mockedCartService.setItemQuantity).toHaveBeenCalledWith("user-1", {
      dishId: "D0001",
      quantity: 0,
    });
  });
});
