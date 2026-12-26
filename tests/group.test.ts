import { describe, expect, it } from "vitest";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { createAuthService } from "@/server/auth";
import { createCartService } from "@/server/cart";
import { hashToken } from "@/server/crypto";
import {
  GROUP_ORDER_TTL_MS,
  createGroupService,
} from "@/server/group";
import { createOrderService } from "@/server/order";
import { createPreviewService } from "@/server/preview";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCartRepository } from "./helpers/memory-cart-repo";
import { createMemoryCatalogRepository } from "./helpers/memory-catalog-repo";
import { createMemoryGroupRepository } from "./helpers/memory-group-repo";
import { createMemoryOrderRepository } from "./helpers/memory-order-repo";

const RESTAURANTS: RestaurantRow[] = [
  {
    id: "r_open",
    name: "Shared Kitchen",
    city: "Bengaluru",
    cuisine: "South Indian",
    description: "Good food",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.6,
    openHours: "07:00-23:00",
    openTimeMinutes: 7 * 60,
    closeTimeMinutes: 23 * 60,
    isOpen: true,
    priceBand: 2,
  },
];

const DISHES: DishRow[] = [
  {
    id: "d_dosa",
    restaurantId: "r_open",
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
    id: "d_idli",
    restaurantId: "r_open",
    name: "Steamed Idli",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 1,
    allergens: [],
    pricePaise: 10000,
    prepMinutes: 10,
    rating: 4.5,
  },
  {
    id: "d_peanut",
    restaurantId: "r_open",
    name: "Peanut Chutney Dosa",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: ["peanut"],
    pricePaise: 14000,
    prepMinutes: 10,
    rating: 4.4,
  },
  {
    id: "d_dairy",
    restaurantId: "r_open",
    name: "Ghee Roast Dosa",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: ["dairy"],
    pricePaise: 18000,
    prepMinutes: 12,
    rating: 4.7,
  },
  {
    id: "d_nonveg",
    restaurantId: "r_open",
    name: "Chicken Dosa",
    vegType: "nonveg",
    jainFriendly: false,
    spiceLevel: 3,
    allergens: [],
    pricePaise: 22000,
    prepMinutes: 15,
    rating: 4.5,
  },
];

async function setupHarness(options?: {
  maxRequestsPerLink?: number;
  maxItemsPerGuest?: number;
}) {
  let now = new Date("2026-12-25T07:00:00.000Z"); // 12:30 IST
  const authMem = createMemoryAuthRepository();
  const catalogRepo = createMemoryCatalogRepository(RESTAURANTS, DISHES);
  const cartMem = createMemoryCartRepository();
  const groupMem = createMemoryGroupRepository();
  const orderMem = createMemoryOrderRepository({
    authStore: authMem.store,
    cartStore: cartMem.store,
    getRestaurants: () => RESTAURANTS,
    getDishes: () => DISHES,
  });

  const authService = createAuthService(authMem.repo, () => now);
  const cartService = createCartService(
    cartMem.repo,
    catalogRepo,
    authService,
    () => now
  );
  const previewService = createPreviewService(
    orderMem.repo,
    cartMem.repo,
    catalogRepo,
    authService,
    () => now
  );
  const orderService = createOrderService(orderMem.repo, () => now);
  const groupService = createGroupService({
    groupRepo: groupMem.repo,
    cartRepo: cartMem.repo,
    cartService,
    catalogRepo,
    authService,
    nowFn: () => now,
    maxRequestsPerLink: options?.maxRequestsPerLink,
    maxItemsPerGuest: options?.maxItemsPerGuest,
  });

  const { user: host } = await authService.signup({
    email: "secret-host@example.com",
    password: "password123",
    name: "Secret Host",
    city: "Bengaluru",
    diet: "veg",
  });
  await authService.updateProfile(host.id, {
    addressLabel: "Secret Flat 42, Indiranagar",
    lat: 12.9716,
    lng: 77.5946,
    allergens: ["peanut"],
    budgetPaise: 200000,
  });

  return {
    host,
    authService,
    cartService,
    previewService,
    orderService,
    groupService,
    groupStore: groupMem.store,
    advanceMs: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe("group orders", () => {
  it("stores only hashed token (>=128-bit entropy), lets guest fill shared cart, and invalidates host preview", async () => {
    const h = await setupHarness();
    await h.cartService.setItemQuantity(h.host.id, {
      dishId: "d_dosa",
      quantity: 1,
    });
    const initialPreview = await h.previewService.createPreview(h.host.id, {});

    const started = await h.groupService.startGroupOrder(h.host.id);
    expect(started.token.length).toBeGreaterThanOrEqual(32); // grp_ + 32 bytes base64url (~256 bits)
    expect(started.sharePath).toBe(`/group/${started.token}`);

    const stored = [...h.groupStore.byId.values()][0]!;
    expect(stored.tokenHash).toBe(hashToken(started.token));
    expect(stored.tokenHash).not.toBe(started.token);
    expect(JSON.stringify(stored)).not.toContain(started.token);

    // Guest adds a safe dish.
    const added = await h.groupService.addGuestItem(started.token, {
      dishId: "d_idli",
      quantity: 2,
      guest: { name: "Asha", diet: "veg", allergens: [] },
    });
    expect(added.view.items).toHaveLength(2);
    expect(added.view.items.find((i) => i.dishId === "d_dosa")?.addedBy).toBe(
      "Host"
    );
    expect(added.view.items.find((i) => i.dishId === "d_idli")).toMatchObject({
      addedBy: "Asha",
      quantity: 2,
      isMine: true,
    });

    // Host cart view shows who added each item, and version bumped past initialPreview.
    const hostCart = await h.cartService.getCart(h.host.id);
    expect(hostCart.version).toBeGreaterThan(initialPreview.cartVersion);
    expect(hostCart.items.find((i) => i.dishId === "d_idli")?.addedBy).toBe(
      "Asha"
    );

    // Earlier preview must now be rejected because cart version changed.
    await expect(
      h.orderService.placeOrder(h.host.id, {
        confirmationId: initialPreview.confirmationId!,
        idempotencyKey: "k1",
      })
    ).rejects.toMatchObject({ code: "CART_CHANGED" });

    // Host creates a fresh preview and places the order cleanly.
    const freshPreview = await h.previewService.createPreview(h.host.id, {});
    const placed = await h.orderService.placeOrder(h.host.id, {
      confirmationId: freshPreview.confirmationId!,
      idempotencyKey: "k2",
    });
    expect(placed.totalPaise).toBe(35000);
  });

  it("rejects guessed token, expired link, and closed link", async () => {
    const h = await setupHarness();
    const started = await h.groupService.startGroupOrder(h.host.id);

    // Guessed token -> 404.
    await expect(
      h.groupService.getGuestView("grp_wrong_guessed_token_1234567890")
    ).rejects.toMatchObject({ status: 404, code: "GROUP_NOT_FOUND" });

    // Close link -> 410.
    await h.groupService.closeGroupOrder(h.host.id);
    await expect(
      h.groupService.getGuestView(started.token)
    ).rejects.toMatchObject({ status: 410, code: "GROUP_CLOSED" });

    // Start new link and expire past 2 hours -> 410.
    const second = await h.groupService.startGroupOrder(h.host.id);
    h.advanceMs(GROUP_ORDER_TTL_MS + 1000);
    await expect(
      h.groupService.getGuestView(second.token)
    ).rejects.toMatchObject({ status: 410, code: "GROUP_EXPIRED" });
  });

  it("enforces both guest and host safety checks and hides host allergens", async () => {
    const h = await setupHarness();
    await h.cartService.setItemQuantity(h.host.id, {
      dishId: "d_dosa",
      quantity: 1,
    });
    const started = await h.groupService.startGroupOrder(h.host.id);

    // Host is allergic to peanut; guest has no allergens -> rejected.
    try {
      await h.groupService.addGuestItem(started.token, {
        dishId: "d_peanut",
        quantity: 1,
        guest: { name: "Ravi", diet: "nonveg", allergens: [] },
      });
      expect.unreachable("should reject host allergen conflict");
    } catch (err) {
      const e = err as { code?: string; message?: string };
      expect(e.code).toBe("UNSAFE_FOR_HOST");
      expect(e.message?.toLowerCase()).not.toContain("peanut");
    }

    // Host is veg; guest is nonveg -> rejected.
    await expect(
      h.groupService.addGuestItem(started.token, {
        dishId: "d_nonveg",
        quantity: 1,
        guest: { name: "Ravi", diet: "nonveg", allergens: [] },
      })
    ).rejects.toMatchObject({ code: "UNSAFE_FOR_HOST" });

    // Safe for host, but violates guest's dairy allergen -> rejected.
    await expect(
      h.groupService.addGuestItem(started.token, {
        dishId: "d_dairy",
        quantity: 1,
        guest: { name: "Meera", diet: "veg", allergens: ["dairy"] },
      })
    ).rejects.toMatchObject({ code: "UNSAFE_FOR_GUEST" });
  });

  it("prevents guests from editing or removing host or other guests' items", async () => {
    const h = await setupHarness();
    await h.cartService.setItemQuantity(h.host.id, {
      dishId: "d_dosa",
      quantity: 1,
    });
    const started = await h.groupService.startGroupOrder(h.host.id);

    const guestA = await h.groupService.addGuestItem(started.token, {
      dishId: "d_idli",
      quantity: 1,
      guest: { name: "Asha", diet: "veg", allergens: [] },
    });

    // Guest B adds another dish and tries to remove/overwrite Guest A's and Host's items.
    const guestB = await h.groupService.addGuestItem(started.token, {
      dishId: "d_dairy",
      quantity: 1,
      guest: { name: "Karan", diet: "veg", allergens: [] },
    });

    await expect(
      h.groupService.removeGuestItem(started.token, "d_idli", guestB.guestToken)
    ).rejects.toMatchObject({ status: 403, code: "NOT_ITEM_OWNER" });

    await expect(
      h.groupService.removeGuestItem(started.token, "d_dosa", guestB.guestToken)
    ).rejects.toMatchObject({ status: 403, code: "NOT_ITEM_OWNER" });

    await expect(
      h.groupService.addGuestItem(
        started.token,
        {
          dishId: "d_idli",
          quantity: 3,
          guest: { name: "Karan", diet: "veg", allergens: [] },
        },
        guestB.guestToken
      )
    ).rejects.toMatchObject({ status: 403, code: "NOT_ITEM_OWNER" });

    // Guest A can remove their own item.
    const afterRemove = await h.groupService.removeGuestItem(
      started.token,
      "d_idli",
      guestA.guestToken
    );
    expect(afterRemove.items.some((i) => i.dishId === "d_idli")).toBe(false);
  });

  it("never exposes host private data to guests and enforces item and request limits", async () => {
    const h = await setupHarness({
      maxItemsPerGuest: 3,
      maxRequestsPerLink: 4,
    });
    await h.cartService.setItemQuantity(h.host.id, {
      dishId: "d_dosa",
      quantity: 1,
    });
    const started = await h.groupService.startGroupOrder(h.host.id);

    const view = await h.groupService.getGuestView(started.token);
    expect(Object.keys(view).sort()).toEqual([
      "group",
      "itemCount",
      "items",
      "menu",
      "restaurant",
      "totalPaise",
    ]);
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("Secret Flat 42");
    expect(serialized).not.toContain("secret-host@example.com");
    expect(serialized).not.toContain("Secret Host");
    expect(serialized).not.toContain("addedByGuestId");
    expect(serialized).not.toContain("budget");
    expect(serialized).not.toContain("orders");
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain(started.token);
    expect(serialized).not.toContain(h.host.id);

    // Exceeding per-guest item cap (3) -> 400.
    await expect(
      h.groupService.addGuestItem(started.token, {
        dishId: "d_idli",
        quantity: 4,
        guest: { name: "Asha", diet: "veg", allergens: [] },
      })
    ).rejects.toMatchObject({ code: "GUEST_ITEM_LIMIT" });

    // Remaining requests: 2 more succeed (total 4), then 5th -> 429.
    await h.groupService.getGuestView(started.token);
    await h.groupService.getGuestView(started.token);
    await expect(
      h.groupService.getGuestView(started.token)
    ).rejects.toMatchObject({
      status: 429,
      code: "GROUP_REQUEST_LIMIT_REACHED",
    });
  });
});
