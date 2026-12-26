import { z } from "zod";
import { getAuthService, type AuthService } from "./auth";
import { getCartService, type CartService } from "./cart";
import { getCartRepository, type CartRepository } from "./cart-repo";
import { getCatalogRepository, type CatalogRepository } from "./catalog-repo";
import { generateOpaqueToken, hashToken } from "./crypto";
import { AppError } from "./errors";
import {
  getGroupRepository,
  type GroupOrderRecord,
  type GroupRepository,
} from "./group-repo";
import { isRestaurantOpen } from "./opening";
import { evaluateDishSafety } from "./safety";

/** Group order links expire after 2 hours. */
export const GROUP_ORDER_TTL_MS = 2 * 60 * 60 * 1000;

/** Max total item quantity a single guest can hold in the shared cart. */
export const MAX_ITEMS_PER_GUEST = 10;

/** Max total guest API requests allowed per group order link. */
export const MAX_REQUESTS_PER_LINK = 60;

export const GUEST_COOKIE_NAME = "tg_group_guest";

const guestProfileSchema = z.object({
  name: z.string().trim().min(1, "Guest name is required").max(50),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z
    .array(z.string().trim().toLowerCase().min(1).max(40))
    .max(20)
    .default([]),
});

const guestAddItemSchema = z.object({
  dishId: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(MAX_ITEMS_PER_GUEST),
  guest: guestProfileSchema,
});

export interface HostGroupSummary {
  id: string;
  status: "open" | "closed";
  expiresAt: string;
  closedAt: string | null;
  requestCount: number;
  maxRequests: number;
  maxItemsPerGuest: number;
}

export interface GuestGroupView {
  group: {
    status: "open";
    expiresAt: string;
    requestCount: number;
    maxRequests: number;
    maxItemsPerGuest: number;
  };
  restaurant: {
    id: string;
    name: string;
    cuisine: string;
    openHours: string;
    isOpenNow: boolean;
  } | null;
  menu: Array<{
    id: string;
    name: string;
    vegType: "veg" | "egg" | "nonveg";
    jainFriendly: boolean;
    spiceLevel: number;
    allergens: string[];
    pricePaise: number;
    prepMinutes: number;
    rating: number;
  }>;
  items: Array<{
    dishId: string;
    name: string;
    unitPricePaise: number;
    quantity: number;
    lineTotalPaise: number;
    addedBy: string;
    isMine: boolean;
  }>;
  itemCount: number;
  totalPaise: number;
}

function toHostSummary(row: GroupOrderRecord): HostGroupSummary {
  return {
    id: row.id,
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    requestCount: row.requestCount,
    maxRequests: MAX_REQUESTS_PER_LINK,
    maxItemsPerGuest: MAX_ITEMS_PER_GUEST,
  };
}

function parseOrThrow<T>(
  parsed:
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: Array<{ message: string }> };
      }
): T {
  if (!parsed.success) {
    throw new AppError(
      400,
      "INVALID_INPUT",
      parsed.error.issues.map((i) => i.message).join("; ")
    );
  }
  return parsed.data;
}

export interface GroupServiceDependencies {
  groupRepo?: GroupRepository;
  cartRepo?: CartRepository;
  cartService?: Pick<CartService, "setItemQuantity">;
  catalogRepo?: CatalogRepository;
  authService?: Pick<AuthService, "getProfile">;
  nowFn?: () => Date;
  maxRequestsPerLink?: number;
  maxItemsPerGuest?: number;
  ttlMs?: number;
}

export function createGroupService(deps: GroupServiceDependencies = {}) {
  const groupRepo = deps.groupRepo ?? getGroupRepository();
  const cartRepo = deps.cartRepo ?? getCartRepository();
  const cartService = deps.cartService ?? getCartService();
  const catalogRepo = deps.catalogRepo ?? getCatalogRepository();
  const authService = deps.authService ?? getAuthService();
  const nowFn = deps.nowFn ?? (() => new Date());
  const maxRequests = deps.maxRequestsPerLink ?? MAX_REQUESTS_PER_LINK;
  const maxItemsPerGuest = deps.maxItemsPerGuest ?? MAX_ITEMS_PER_GUEST;
  const ttlMs = deps.ttlMs ?? GROUP_ORDER_TTL_MS;

  async function resolveActiveGroup(
    rawToken: string,
    now: Date
  ): Promise<GroupOrderRecord> {
    const trimmed = rawToken.trim();
    if (!trimmed || trimmed.length < 16 || trimmed.length > 256) {
      throw new AppError(404, "GROUP_NOT_FOUND", "Group order link not found.");
    }
    const tokenHash = hashToken(trimmed);
    const group = await groupRepo.getByTokenHash(tokenHash);
    if (!group) {
      throw new AppError(404, "GROUP_NOT_FOUND", "Group order link not found.");
    }
    if (group.status === "closed") {
      throw new AppError(410, "GROUP_CLOSED", "This group order is closed.");
    }
    if (group.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(410, "GROUP_EXPIRED", "This group order link has expired.");
    }

    const updated = await groupRepo.consumeRequest(group.id, now, maxRequests);
    if (!updated) {
      throw new AppError(
        429,
        "GROUP_REQUEST_LIMIT_REACHED",
        "This group order link has reached its request limit."
      );
    }
    return updated;
  }

  /**
   * Builds a strictly sanitized guest view.
   * NEVER exposes host address, coordinates, city, diet, allergens, budget,
   * email, orders, tokenHash, raw tokens, or other guests' opaque IDs.
   */
  async function buildGuestView(
    group: GroupOrderRecord,
    viewerGuestId: string | null,
    now: Date
  ): Promise<GuestGroupView> {
    const cartWithItems = await cartRepo.getCartByUserId(group.hostUserId);
    const restaurantId = cartWithItems?.cart.restaurantId ?? null;

    let restaurantView: GuestGroupView["restaurant"] = null;
    let menuView: GuestGroupView["menu"] = [];
    if (restaurantId) {
      const restaurant = await catalogRepo.getRestaurantById(restaurantId);
      if (restaurant) {
        restaurantView = {
          id: restaurant.id,
          name: restaurant.name,
          cuisine: restaurant.cuisine,
          openHours: restaurant.openHours,
          isOpenNow: isRestaurantOpen(restaurant, now),
        };
        const dishRows = await catalogRepo.listDishesByRestaurantIds([
          restaurant.id,
        ]);
        menuView = dishRows.map((d) => ({
          id: d.id,
          name: d.name,
          vegType: d.vegType,
          jainFriendly: d.jainFriendly,
          spiceLevel: d.spiceLevel,
          allergens: [...d.allergens],
          pricePaise: d.pricePaise,
          prepMinutes: d.prepMinutes,
          rating: d.rating,
        }));
      }
    }

    const cartItems = cartWithItems?.items ?? [];
    const dishRows =
      cartItems.length > 0
        ? await catalogRepo.listDishesByIds(cartItems.map((i) => i.dishId))
        : [];
    const dishMap = new Map(dishRows.map((d) => [d.id, d]));

    const items: GuestGroupView["items"] = [];
    let itemCount = 0;
    let totalPaise = 0;

    for (const item of cartItems) {
      const dish = dishMap.get(item.dishId);
      if (!dish) continue;
      const lineTotalPaise = dish.pricePaise * item.quantity;
      itemCount += item.quantity;
      totalPaise += lineTotalPaise;
      items.push({
        dishId: dish.id,
        name: dish.name,
        unitPricePaise: dish.pricePaise,
        quantity: item.quantity,
        lineTotalPaise,
        addedBy: item.addedBy ?? "Host",
        isMine:
          viewerGuestId !== null &&
          Boolean(item.addedByGuestId) &&
          item.addedByGuestId === viewerGuestId,
      });
    }

    return {
      group: {
        status: "open",
        expiresAt: group.expiresAt.toISOString(),
        requestCount: group.requestCount,
        maxRequests,
        maxItemsPerGuest,
      },
      restaurant: restaurantView,
      menu: menuView,
      items,
      itemCount,
      totalPaise,
    };
  }

  return {
    async startGroupOrder(hostUserId: string): Promise<{
      group: HostGroupSummary;
      token: string;
      sharePath: string;
    }> {
      const now = nowFn();
      // Ensure host cart row exists so the group order is linked to it.
      const cart = await cartRepo.ensureCartForUser(hostUserId, now);
      // 256 bits of CSPRNG entropy (exceeds 128-bit minimum). Stored only as SHA-256 hash.
      const { rawToken, tokenHash } = generateOpaqueToken("grp");
      const expiresAt = new Date(now.getTime() + ttlMs);
      const created = await groupRepo.createGroupOrder({
        hostUserId,
        cartId: cart.id,
        tokenHash,
        expiresAt,
        now,
      });
      return {
        group: toHostSummary(created),
        token: rawToken,
        sharePath: `/group/${rawToken}`,
      };
    },

    async getHostGroupOrder(hostUserId: string): Promise<HostGroupSummary | null> {
      const latest = await groupRepo.getLatestByHostUserId(hostUserId);
      if (!latest) return null;
      return toHostSummary(latest);
    },

    async closeGroupOrder(hostUserId: string): Promise<HostGroupSummary> {
      const now = nowFn();
      const closed = await groupRepo.closeOpenByHostUserId(hostUserId, now);
      if (!closed) {
        throw new AppError(
          404,
          "GROUP_NOT_FOUND",
          "No open group order to close."
        );
      }
      return toHostSummary(closed);
    },

    async getGuestView(
      rawToken: string,
      rawGuestToken?: string | null
    ): Promise<GuestGroupView> {
      const now = nowFn();
      const group = await resolveActiveGroup(rawToken, now);
      const viewerGuestId = rawGuestToken ? hashToken(rawGuestToken) : null;
      return buildGuestView(group, viewerGuestId, now);
    },

    async addGuestItem(
      rawToken: string,
      rawBody: unknown,
      rawGuestToken?: string | null
    ): Promise<{ view: GuestGroupView; guestToken: string }> {
      const now = nowFn();
      const group = await resolveActiveGroup(rawToken, now);
      const input = parseOrThrow(guestAddItemSchema.safeParse(rawBody));

      const guestToken = rawGuestToken?.trim()
        ? rawGuestToken.trim()
        : generateOpaqueToken("gst").rawToken;
      const guestId = hashToken(guestToken);

      const dish = await catalogRepo.getDishById(input.dishId);
      if (!dish) {
        throw new AppError(404, "DISH_NOT_FOUND", "Dish not found.");
      }

      // 1. Safety check against the GUEST's own diet and allergens.
      const guestSafety = evaluateDishSafety(dish, {
        diet: input.guest.diet,
        allergens: input.guest.allergens,
      });
      if (!guestSafety.safe) {
        throw new AppError(
          400,
          "UNSAFE_FOR_GUEST",
          `This dish is unsafe for your diet/allergens (${guestSafety.reason}).`
        );
      }

      // 2. Safety check against the HOST's profile (without leaking host details).
      const hostProfile = await authService.getProfile(group.hostUserId);
      const hostSafety = evaluateDishSafety(dish, hostProfile);
      if (!hostSafety.safe) {
        throw new AppError(
          400,
          "UNSAFE_FOR_HOST",
          "This dish conflicts with the group order's dietary or allergen restrictions."
        );
      }

      // Enforce host's active restaurant (guests add dishes from the host's restaurant).
      const existingCart = await cartRepo.getCartByUserId(group.hostUserId);
      if (!existingCart || !existingCart.cart.restaurantId) {
        throw new AppError(
          409,
          "RESTAURANT_NOT_SELECTED",
          "Waiting for the host to select a restaurant by adding the first item."
        );
      }
      if (dish.restaurantId !== existingCart.cart.restaurantId) {
        throw new AppError(
          409,
          "DIFFERENT_RESTAURANT",
          "Please pick a dish from the host's selected restaurant."
        );
      }

      // Enforce per-guest total item cap.
      const guestItemsTotal = existingCart.items
        .filter((i) => i.addedByGuestId === guestId && i.dishId !== dish.id)
        .reduce((sum, i) => sum + i.quantity, 0);
      if (guestItemsTotal + input.quantity > maxItemsPerGuest) {
        throw new AppError(
          400,
          "GUEST_ITEM_LIMIT",
          `Each guest can add at most ${maxItemsPerGuest} items total.`
        );
      }

      // Reuse cartService.setItemQuantity (re-checks host safety, open hours, and raises cart.version).
      await cartService.setItemQuantity(
        group.hostUserId,
        { dishId: dish.id, quantity: input.quantity },
        {
          addedBy: input.guest.name,
          addedByGuestId: guestId,
          requireGuestOwner: guestId,
        }
      );

      const view = await buildGuestView(group, guestId, now);
      return { view, guestToken };
    },

    async removeGuestItem(
      rawToken: string,
      dishId: string,
      rawGuestToken?: string | null
    ): Promise<GuestGroupView> {
      const now = nowFn();
      const group = await resolveActiveGroup(rawToken, now);
      if (!rawGuestToken?.trim()) {
        throw new AppError(
          403,
          "NOT_ITEM_OWNER",
          "Guests can only remove items they added."
        );
      }
      const guestId = hashToken(rawGuestToken.trim());

      await cartService.setItemQuantity(
        group.hostUserId,
        { dishId, quantity: 0 },
        { requireGuestOwner: guestId }
      );

      return buildGuestView(group, guestId, now);
    },
  };
}

export type GroupService = ReturnType<typeof createGroupService>;

let defaultService: GroupService | undefined;

export function getGroupService(): GroupService {
  if (!defaultService) {
    defaultService = createGroupService();
  }
  return defaultService;
}
