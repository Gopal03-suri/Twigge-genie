import type { DishRow, RestaurantRow } from "@/db/schema";
import {
  formatZodError,
  setCartItemSchema,
} from "@/lib/validation";
import { getAuthService, type AuthService } from "./auth";
import type { UserProfile } from "./auth-repo";
import {
  getCartRepository,
  type CartRepository,
  type CartWithItems,
} from "./cart-repo";
import { getCatalogRepository, type CatalogRepository } from "./catalog-repo";
import { estimateEtaBreakdown, isValidCoordinates } from "./eta";
import { AppError } from "./errors";
import { IST_TIMEZONE, isRestaurantOpen } from "./opening";
import { evaluateDishSafety, isSafe } from "./safety";
import type { RestaurantDto } from "./search";

export type CartWarningCode =
  | "RESTAURANT_CLOSED"
  | "UNSAFE_ITEM"
  | "ITEM_UNAVAILABLE"
  | "MISSING_LOCATION"
  | "OVER_BUDGET";

export interface CartWarning {
  code: CartWarningCode;
  message: string;
  dishId?: string;
}

export interface CartItemView {
  dishId: string;
  name: string;
  vegType: DishRow["vegType"];
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  prepMinutes: number;
  safe: boolean;
  addedBy: string;
}

export interface CartView {
  cartId: string | null;
  version: number;
  restaurant: RestaurantDto | null;
  items: CartItemView[];
  itemCount: number;
  subtotalPaise: number;
  totalPaise: number;
  distanceKm: number | null;
  travelMinutes: number | null;
  prepMinutes: number | null;
  etaMinutes: number | null;
  warnings: CartWarning[];
  checkedAt: string;
  timezone: typeof IST_TIMEZONE;
}

function parseOrThrow<T>(
  parsed:
    | { success: true; data: T }
    | { success: false; error: Parameters<typeof formatZodError>[0] }
): T {
  if (!parsed.success) {
    throw new AppError(400, "INVALID_INPUT", formatZodError(parsed.error));
  }
  return parsed.data;
}

function toRestaurantDto(
  restaurant: RestaurantRow,
  isOpenNow: boolean
): RestaurantDto {
  return {
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    description: restaurant.description,
    lat: restaurant.lat,
    lng: restaurant.lng,
    rating: restaurant.rating,
    openHours: restaurant.openHours,
    isOpen: restaurant.isOpen,
    isOpenNow,
    priceBand: restaurant.priceBand,
  };
}

function emptyCartView(cart: CartWithItems | null, now: Date): CartView {
  return {
    cartId: cart?.cart.id ?? null,
    version: cart?.cart.version ?? 0,
    restaurant: null,
    items: [],
    itemCount: 0,
    subtotalPaise: 0,
    totalPaise: 0,
    distanceKm: null,
    travelMinutes: null,
    prepMinutes: null,
    etaMinutes: null,
    warnings: [],
    checkedAt: now.toISOString(),
    timezone: IST_TIMEZONE,
  };
}

export function createCartService(
  cartRepo: CartRepository = getCartRepository(),
  catalogRepo: CatalogRepository = getCatalogRepository(),
  authService: Pick<AuthService, "getProfile"> = getAuthService(),
  nowFn: () => Date = () => new Date()
) {
  async function buildCartView(
    cartWithItems: CartWithItems | null,
    profile: UserProfile,
    now: Date
  ): Promise<CartView> {
    if (!cartWithItems || cartWithItems.items.length === 0) {
      return emptyCartView(cartWithItems, now);
    }

    const warnings: CartWarning[] = [];
    const restaurant = cartWithItems.cart.restaurantId
      ? await catalogRepo.getRestaurantById(cartWithItems.cart.restaurantId)
      : null;

    let restaurantDto: RestaurantDto | null = null;
    if (restaurant) {
      const isOpenNow = isRestaurantOpen(restaurant, now);
      restaurantDto = toRestaurantDto(restaurant, isOpenNow);
      if (!isOpenNow) {
        warnings.push({
          code: "RESTAURANT_CLOSED",
          message: "This restaurant is currently closed in Asia/Kolkata.",
        });
      }
    }

    const dishRows = await catalogRepo.listDishesByIds(
      cartWithItems.items.map((item) => item.dishId)
    );
    const dishMap = new Map<string, DishRow>();
    for (const row of dishRows) {
      dishMap.set(row.id, row);
    }

    const items: CartItemView[] = [];
    let itemCount = 0;
    let subtotalPaise = 0;
    let maxPrepMinutes = 0;

    for (const item of cartWithItems.items) {
      const dish = dishMap.get(item.dishId);
      if (!dish) {
        warnings.push({
          code: "ITEM_UNAVAILABLE",
          message: `Dish ${item.dishId} is no longer available.`,
          dishId: item.dishId,
        });
        continue;
      }

      const safe = isSafe(dish, profile);
      if (!safe) {
        warnings.push({
          code: "UNSAFE_ITEM",
          message: `${dish.name} does not match your current dietary or allergen profile.`,
          dishId: dish.id,
        });
      }

      const lineTotalPaise = dish.pricePaise * item.quantity;
      itemCount += item.quantity;
      subtotalPaise += lineTotalPaise;
      if (dish.prepMinutes > maxPrepMinutes) {
        maxPrepMinutes = dish.prepMinutes;
      }

      items.push({
        dishId: dish.id,
        name: dish.name,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        spiceLevel: dish.spiceLevel,
        allergens: [...dish.allergens],
        unitPricePaise: dish.pricePaise,
        quantity: item.quantity,
        lineTotalPaise,
        prepMinutes: dish.prepMinutes,
        safe,
        addedBy: item.addedBy ?? "Host",
      });
    }

    const userCoords = isValidCoordinates({ lat: profile.lat, lng: profile.lng })
      ? { lat: profile.lat, lng: profile.lng }
      : null;

    if (!userCoords) {
      warnings.push({
        code: "MISSING_LOCATION",
        message: "Delivery coordinates are missing; ETA cannot be calculated.",
      });
    }

    const eta =
      restaurant && userCoords
        ? estimateEtaBreakdown({
            prepMinutes: maxPrepMinutes,
            from: { lat: restaurant.lat, lng: restaurant.lng },
            to: userCoords,
          })
        : null;

    const totalPaise = subtotalPaise;
    if (profile.budgetPaise !== null && totalPaise > profile.budgetPaise) {
      warnings.push({
        code: "OVER_BUDGET",
        message: "Cart total exceeds your configured budget.",
      });
    }

    return {
      cartId: cartWithItems.cart.id,
      version: cartWithItems.cart.version,
      restaurant: restaurantDto,
      items,
      itemCount,
      subtotalPaise,
      totalPaise,
      distanceKm: eta?.distanceKm ?? null,
      travelMinutes: eta?.travelMinutes ?? null,
      prepMinutes: eta?.prepMinutes ?? (items.length > 0 ? maxPrepMinutes : null),
      etaMinutes: eta?.etaMinutes ?? null,
      warnings,
      checkedAt: now.toISOString(),
      timezone: IST_TIMEZONE,
    };
  }

  return {
    async getCart(userId: string): Promise<CartView> {
      const profile = await authService.getProfile(userId);
      const now = nowFn();
      const cartWithItems = await cartRepo.getCartByUserId(userId);
      return buildCartView(cartWithItems, profile, now);
    },

    async setItemQuantity(
      userId: string,
      rawInput: unknown,
      ownerOptions?: {
        addedBy?: string;
        addedByGuestId?: string | null;
        requireGuestOwner?: string;
      }
    ): Promise<CartView> {
      // Zod strips unknown fields (user_id, userId, pricePaise, restaurantId, version).
      const input = parseOrThrow(setCartItemSchema.safeParse(rawInput));
      const profile = await authService.getProfile(userId);
      const now = nowFn();

      if (input.quantity === 0) {
        // Removing an item is always allowed even if the restaurant closed or profile changed.
        const updated = await cartRepo.setItemQuantity({
          userId,
          dishId: input.dishId,
          restaurantId: null,
          quantity: 0,
          requireGuestOwner: ownerOptions?.requireGuestOwner,
          now,
        });
        return buildCartView(updated, profile, now);
      }

      const dish = await catalogRepo.getDishById(input.dishId);
      if (!dish) {
        throw new AppError(404, "DISH_NOT_FOUND", "Dish not found");
      }

      const safety = evaluateDishSafety(dish, profile);
      if (!safety.safe) {
        throw new AppError(
          400,
          "UNSAFE_DISH",
          `This dish is unsafe for your profile (${safety.reason}).`
        );
      }

      const restaurant = await catalogRepo.getRestaurantById(dish.restaurantId);
      if (!restaurant) {
        throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found");
      }

      if (!isRestaurantOpen(restaurant, now)) {
        throw new AppError(
          409,
          "RESTAURANT_CLOSED",
          "Cannot add items from a restaurant that is currently closed."
        );
      }

      const updated = await cartRepo.setItemQuantity({
        userId,
        dishId: dish.id,
        restaurantId: restaurant.id,
        quantity: input.quantity,
        addedBy: ownerOptions?.addedBy,
        addedByGuestId: ownerOptions?.addedByGuestId,
        requireGuestOwner: ownerOptions?.requireGuestOwner,
        now,
      });

      return buildCartView(updated, profile, now);
    },

    async clearCart(userId: string): Promise<CartView> {
      const profile = await authService.getProfile(userId);
      const now = nowFn();
      const updated = await cartRepo.clearCart(userId, now);
      return buildCartView(updated, profile, now);
    },
  };
}

export type CartService = ReturnType<typeof createCartService>;

let defaultService: CartService | undefined;

export function getCartService(): CartService {
  if (!defaultService) {
    defaultService = createCartService();
  }
  return defaultService;
}
