import { createHash } from "node:crypto";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { formatZodError, orderPreviewSchema } from "@/lib/validation";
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
import {
  getOrderRepository,
  type OrderPreviewSnapshot,
  type OrderPreviewSnapshotItem,
  type OrderRepository,
} from "./order-repo";
import { evaluateDishSafety } from "./safety";

/** Orders strictly above ₹2,000.00 (200000 paise) require confirm_high_value: true. */
export const HIGH_VALUE_THRESHOLD_PAISE = 200_000;

/** Confirmation ids expire 5 minutes after creation. */
export const PREVIEW_TTL_MS = 5 * 60 * 1000;

export interface PreviewResponse {
  needs_confirmation: boolean;
  confirmationId: string | null;
  expiresAt: string | null;
  cartVersion: number;
  restaurant: {
    id: string;
    name: string;
    cuisine: string;
  };
  items: OrderPreviewSnapshotItem[];
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  deliveryAddress: string;
  distanceKm: number;
  travelMinutes: number;
  prepMinutes: number;
  etaMinutes: number;
  effectiveBudgetPaise: number | null;
  highValueThresholdPaise: number;
  checkedAt: string;
  timezone: typeof IST_TIMEZONE;
}

export interface EvaluatedCheckout {
  restaurant: RestaurantRow;
  items: OrderPreviewSnapshotItem[];
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  distanceKm: number;
  travelMinutes: number;
  prepMinutes: number;
  etaMinutes: number;
  deliveryAddress: string;
  deliveryLat: number;
  deliveryLng: number;
  effectiveBudgetPaise: number | null;
  cartHash: string;
  requiresHighValueConfirm: boolean;
  snapshotJson: OrderPreviewSnapshot;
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

export function computeCartHash(input: {
  restaurantId: string;
  items: OrderPreviewSnapshotItem[];
  deliveryAddress: string;
  deliveryLat: number;
  deliveryLng: number;
}): string {
  const canonical = JSON.stringify({
    restaurantId: input.restaurantId,
    deliveryAddress: input.deliveryAddress,
    deliveryLat: input.deliveryLat,
    deliveryLng: input.deliveryLng,
    items: [...input.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((item) => ({
        dishId: item.dishId,
        quantity: item.quantity,
        unitPricePaise: item.unitPricePaise,
      })),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Shared checkout validation used by both preview creation and transactional order placement.
 * Re-checks cart non-empty, restaurant open in Asia/Kolkata, dish safety, location, pricing
 * (integer paise; deliveryFeePaise and taxPaise are 0 so totalPaise === subtotalPaise),
 * and budget (request max_total, else profile budget).
 */
export function evaluateCheckoutSnapshot(input: {
  profile: UserProfile;
  cartWithItems: CartWithItems | null;
  restaurant: RestaurantRow | null;
  dishes: DishRow[];
  deliveryAddress: string;
  requestMaxTotalPaise: number | null;
  now: Date;
}): EvaluatedCheckout {
  const {
    profile,
    cartWithItems,
    restaurant,
    dishes,
    deliveryAddress,
    requestMaxTotalPaise,
    now,
  } = input;

  if (!cartWithItems || cartWithItems.items.length === 0 || !cartWithItems.cart.restaurantId) {
    throw new AppError(400, "EMPTY_CART", "Your cart is empty.");
  }

  const trimmedAddress = deliveryAddress.trim();
  if (trimmedAddress.length === 0) {
    throw new AppError(
      400,
      "ADDRESS_REQUIRED",
      "A delivery address is required before previewing or placing an order."
    );
  }

  const coords = { lat: profile.lat, lng: profile.lng };
  if (!isValidCoordinates(coords)) {
    throw new AppError(
      400,
      "LOCATION_REQUIRED",
      "Delivery coordinates are required to compute ETA."
    );
  }
  const deliveryLat = coords.lat;
  const deliveryLng = coords.lng;

  if (!restaurant) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found");
  }

  if (!isRestaurantOpen(restaurant, now)) {
    throw new AppError(
      409,
      "RESTAURANT_CLOSED",
      "This restaurant is currently closed in Asia/Kolkata."
    );
  }

  const dishMap = new Map<string, DishRow>();
  for (const dish of dishes) {
    dishMap.set(dish.id, dish);
  }

  const snapshotItems: OrderPreviewSnapshotItem[] = [];
  let subtotalPaise = 0;
  let maxPrepMinutes = 0;

  for (const cartItem of cartWithItems.items) {
    const dish = dishMap.get(cartItem.dishId);
    if (!dish) {
      throw new AppError(
        409,
        "ITEM_UNAVAILABLE",
        `Dish ${cartItem.dishId} is no longer available.`
      );
    }
    if (dish.restaurantId !== restaurant.id) {
      throw new AppError(
        409,
        "DIFFERENT_RESTAURANT",
        "Cart contains items from a different restaurant."
      );
    }

    const safety = evaluateDishSafety(dish, profile);
    if (!safety.safe) {
      throw new AppError(
        400,
        "UNSAFE_DISH",
        `${dish.name} is unsafe for your profile (${safety.reason}).`
      );
    }

    const lineTotalPaise = dish.pricePaise * cartItem.quantity;
    subtotalPaise += lineTotalPaise;
    if (dish.prepMinutes > maxPrepMinutes) {
      maxPrepMinutes = dish.prepMinutes;
    }

    snapshotItems.push({
      dishId: dish.id,
      name: dish.name,
      unitPricePaise: dish.pricePaise,
      quantity: cartItem.quantity,
      lineTotalPaise,
      prepMinutes: dish.prepMinutes,
    });
  }

  snapshotItems.sort((a, b) => a.dishId.localeCompare(b.dishId));

  const deliveryFeePaise = 0;
  const taxPaise = 0;
  const totalPaise = subtotalPaise + deliveryFeePaise + taxPaise;

  const effectiveBudgetPaise =
    requestMaxTotalPaise !== null ? requestMaxTotalPaise : profile.budgetPaise;

  if (effectiveBudgetPaise !== null && totalPaise > effectiveBudgetPaise) {
    throw new AppError(
      400,
      "BUDGET_EXCEEDED",
      `Order total (${totalPaise} paise) exceeds budget limit (${effectiveBudgetPaise} paise).`
    );
  }

  const eta = estimateEtaBreakdown({
    prepMinutes: maxPrepMinutes,
    from: { lat: restaurant.lat, lng: restaurant.lng },
    to: { lat: deliveryLat, lng: deliveryLng },
  });
  if (!eta) {
    throw new AppError(
      400,
      "LOCATION_REQUIRED",
      "Unable to compute ETA for the delivery coordinates."
    );
  }

  const cartHash = computeCartHash({
    restaurantId: restaurant.id,
    items: snapshotItems,
    deliveryAddress: trimmedAddress,
    deliveryLat,
    deliveryLng,
  });

  const requiresHighValueConfirm = totalPaise > HIGH_VALUE_THRESHOLD_PAISE;

  const snapshotJson: OrderPreviewSnapshot = {
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    restaurantCuisine: restaurant.cuisine,
    items: snapshotItems,
    distanceKm: eta.distanceKm,
    travelMinutes: eta.travelMinutes,
    prepMinutes: eta.prepMinutes,
    requestMaxTotalPaise,
    effectiveBudgetPaise,
  };

  return {
    restaurant,
    items: snapshotItems,
    subtotalPaise,
    deliveryFeePaise,
    taxPaise,
    totalPaise,
    distanceKm: eta.distanceKm,
    travelMinutes: eta.travelMinutes,
    prepMinutes: eta.prepMinutes,
    etaMinutes: eta.etaMinutes,
    deliveryAddress: trimmedAddress,
    deliveryLat,
    deliveryLng,
    effectiveBudgetPaise,
    cartHash,
    requiresHighValueConfirm,
    snapshotJson,
  };
}

export function createPreviewService(
  orderRepo: OrderRepository = getOrderRepository(),
  cartRepo: CartRepository = getCartRepository(),
  catalogRepo: CatalogRepository = getCatalogRepository(),
  authService: Pick<AuthService, "getProfile"> = getAuthService(),
  nowFn: () => Date = () => new Date()
) {
  return {
    async createPreview(
      userId: string,
      rawInput: unknown = {}
    ): Promise<PreviewResponse> {
      // Zod strips unknown fields (user_id, userId, totalPaise, cartVersion, etc.).
      const input = parseOrThrow(orderPreviewSchema.safeParse(rawInput ?? {}));
      const profile = await authService.getProfile(userId);
      const now = nowFn();

      const cartWithItems = await cartRepo.getCartByUserId(userId);
      if (!cartWithItems || cartWithItems.items.length === 0 || !cartWithItems.cart.restaurantId) {
        throw new AppError(400, "EMPTY_CART", "Your cart is empty.");
      }

      const restaurant = await catalogRepo.getRestaurantById(
        cartWithItems.cart.restaurantId
      );
      const dishes = await catalogRepo.listDishesByIds(
        cartWithItems.items.map((item) => item.dishId)
      );

      const deliveryAddress =
        input.deliveryAddress ?? profile.addressLabel ?? "";
      const evaluated = evaluateCheckoutSnapshot({
        profile,
        cartWithItems,
        restaurant,
        dishes,
        deliveryAddress,
        requestMaxTotalPaise:
          input.max_total !== undefined ? input.max_total : null,
        now,
      });

      if (
        evaluated.requiresHighValueConfirm &&
        input.confirm_high_value !== true
      ) {
        return {
          needs_confirmation: true,
          confirmationId: null,
          expiresAt: null,
          cartVersion: cartWithItems.cart.version,
          restaurant: {
            id: evaluated.restaurant.id,
            name: evaluated.restaurant.name,
            cuisine: evaluated.restaurant.cuisine,
          },
          items: evaluated.items,
          subtotalPaise: evaluated.subtotalPaise,
          deliveryFeePaise: evaluated.deliveryFeePaise,
          taxPaise: evaluated.taxPaise,
          totalPaise: evaluated.totalPaise,
          deliveryAddress: evaluated.deliveryAddress,
          distanceKm: evaluated.distanceKm,
          travelMinutes: evaluated.travelMinutes,
          prepMinutes: evaluated.prepMinutes,
          etaMinutes: evaluated.etaMinutes,
          effectiveBudgetPaise: evaluated.effectiveBudgetPaise,
          highValueThresholdPaise: HIGH_VALUE_THRESHOLD_PAISE,
          checkedAt: now.toISOString(),
          timezone: IST_TIMEZONE,
        };
      }

      const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);
      const preview = await orderRepo.createPreview({
        userId,
        cartId: cartWithItems.cart.id,
        cartVersion: cartWithItems.cart.version,
        restaurantId: evaluated.restaurant.id,
        deliveryAddress: evaluated.deliveryAddress,
        deliveryLat: evaluated.deliveryLat,
        deliveryLng: evaluated.deliveryLng,
        subtotalPaise: evaluated.subtotalPaise,
        deliveryFeePaise: evaluated.deliveryFeePaise,
        taxPaise: evaluated.taxPaise,
        totalPaise: evaluated.totalPaise,
        etaMinutes: evaluated.etaMinutes,
        requiresHighValueConfirm: evaluated.requiresHighValueConfirm,
        snapshotJson: evaluated.snapshotJson,
        cartHash: evaluated.cartHash,
        expiresAt,
        createdAt: now,
      });

      return {
        needs_confirmation: false,
        confirmationId: preview.id,
        expiresAt: preview.expiresAt.toISOString(),
        cartVersion: preview.cartVersion,
        restaurant: {
          id: evaluated.restaurant.id,
          name: evaluated.restaurant.name,
          cuisine: evaluated.restaurant.cuisine,
        },
        items: evaluated.items,
        subtotalPaise: preview.subtotalPaise,
        deliveryFeePaise: preview.deliveryFeePaise,
        taxPaise: preview.taxPaise,
        totalPaise: preview.totalPaise,
        deliveryAddress: preview.deliveryAddress,
        distanceKm: evaluated.distanceKm,
        travelMinutes: evaluated.travelMinutes,
        prepMinutes: evaluated.prepMinutes,
        etaMinutes: preview.etaMinutes,
        effectiveBudgetPaise: evaluated.effectiveBudgetPaise,
        highValueThresholdPaise: HIGH_VALUE_THRESHOLD_PAISE,
        checkedAt: now.toISOString(),
        timezone: IST_TIMEZONE,
      };
    },
  };
}

export type PreviewService = ReturnType<typeof createPreviewService>;

let defaultService: PreviewService | undefined;

export function getPreviewService(): PreviewService {
  if (!defaultService) {
    defaultService = createPreviewService();
  }
  return defaultService;
}
