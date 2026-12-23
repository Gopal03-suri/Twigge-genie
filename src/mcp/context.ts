import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getAuthService, type AuthService } from "@/server/auth";
import { getCartService, type CartService, type CartView } from "@/server/cart";
import {
  getOrderService,
  type OrderService,
  type OrderView,
} from "@/server/order";
import { getPreviewService, type PreviewService } from "@/server/preview";
import { getSearchService, type SearchService } from "@/server/search";

export interface McpServiceOverrides {
  searchService?: Pick<SearchService, "searchDishes" | "getMenu">;
  cartService?: Pick<CartService, "getCart" | "setItemQuantity">;
  previewService?: Pick<PreviewService, "createPreview">;
  orderService?: Pick<
    OrderService,
    "placeOrder" | "trackOrder" | "cancelOrder"
  >;
}

export interface McpToolDependencies {
  authService: Pick<AuthService, "authenticateBearerToken">;
  getSearchService: () => Pick<SearchService, "searchDishes" | "getMenu">;
  getCartService: () => Pick<CartService, "getCart" | "setItemQuantity">;
  getPreviewService: () => Pick<PreviewService, "createPreview">;
  getOrderService: () => Pick<
    OrderService,
    "placeOrder" | "trackOrder" | "cancelOrder"
  >;
}

export function createMcpToolDependencies(
  authService: Pick<
    AuthService,
    "authenticateBearerToken"
  > = getAuthService(),
  overrides: McpServiceOverrides = {}
): McpToolDependencies {
  return {
    authService,
    getSearchService: () => overrides.searchService ?? getSearchService(),
    getCartService: () => overrides.cartService ?? getCartService(),
    getPreviewService: () => overrides.previewService ?? getPreviewService(),
    getOrderService: () => overrides.orderService ?? getOrderService(),
  };
}

export function requireMcpUserId(ctx: {
  http?: { authInfo?: AuthInfo };
}): string | null {
  const userId = ctx.http?.authInfo?.extra?.userId;
  return typeof userId === "string" && userId.length > 0 ? userId : null;
}

/**
 * Formats integer paise for display (e.g. 24900 -> "₹249", 24950 -> "₹249.50").
 * Uses integer math only to avoid floating-point rounding drift.
 */
export function formatRupees(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return rem === 0
    ? `${sign}₹${rupees}`
    : `${sign}₹${rupees}.${String(rem).padStart(2, "0")}`;
}

export const vegTypeSchema = z.enum(["veg", "egg", "nonveg"]);

export const orderStatusSchema = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

export const cartWarningOutputSchema = z.object({
  code: z.enum([
    "RESTAURANT_CLOSED",
    "UNSAFE_ITEM",
    "ITEM_UNAVAILABLE",
    "MISSING_LOCATION",
    "OVER_BUDGET",
  ]),
  message: z.string(),
  dishId: z.string().optional(),
});

export const cartViewOutputSchema = z.object({
  cartId: z.string().nullable(),
  version: z.number().int(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      cuisine: z.string(),
      rating: z.number(),
      openHours: z.string(),
      isOpenNow: z.boolean(),
      priceBand: z.number().int(),
    })
    .nullable(),
  items: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      vegType: vegTypeSchema,
      jainFriendly: z.boolean(),
      spiceLevel: z.number().int(),
      allergens: z.array(z.string()),
      unitPricePaise: z.number().int(),
      unitPriceRupees: z.string(),
      quantity: z.number().int(),
      lineTotalPaise: z.number().int(),
      lineTotalRupees: z.string(),
      prepMinutes: z.number().int(),
      safe: z.boolean(),
    })
  ),
  itemCount: z.number().int(),
  subtotalPaise: z.number().int(),
  subtotalRupees: z.string(),
  totalPaise: z.number().int(),
  totalRupees: z.string(),
  distanceKm: z.number().nullable(),
  travelMinutes: z.number().int().nullable(),
  prepMinutes: z.number().int().nullable(),
  etaMinutes: z.number().int().nullable(),
  warnings: z.array(cartWarningOutputSchema),
  checkedAt: z.string(),
  timezone: z.string(),
});

export type CartToolOutput = z.infer<typeof cartViewOutputSchema>;

export function toCartToolOutput(cart: CartView): CartToolOutput {
  return {
    cartId: cart.cartId,
    version: cart.version,
    restaurant: cart.restaurant
      ? {
          id: cart.restaurant.id,
          name: cart.restaurant.name,
          city: cart.restaurant.city,
          cuisine: cart.restaurant.cuisine,
          rating: cart.restaurant.rating,
          openHours: cart.restaurant.openHours,
          isOpenNow: cart.restaurant.isOpenNow,
          priceBand: cart.restaurant.priceBand,
        }
      : null,
    items: cart.items.map((item) => ({
      dishId: item.dishId,
      name: item.name,
      vegType: item.vegType,
      jainFriendly: item.jainFriendly,
      spiceLevel: item.spiceLevel,
      allergens: item.allergens,
      unitPricePaise: item.unitPricePaise,
      unitPriceRupees: formatRupees(item.unitPricePaise),
      quantity: item.quantity,
      lineTotalPaise: item.lineTotalPaise,
      lineTotalRupees: formatRupees(item.lineTotalPaise),
      prepMinutes: item.prepMinutes,
      safe: item.safe,
    })),
    itemCount: cart.itemCount,
    subtotalPaise: cart.subtotalPaise,
    subtotalRupees: formatRupees(cart.subtotalPaise),
    totalPaise: cart.totalPaise,
    totalRupees: formatRupees(cart.totalPaise),
    distanceKm: cart.distanceKm,
    travelMinutes: cart.travelMinutes,
    prepMinutes: cart.prepMinutes,
    etaMinutes: cart.etaMinutes,
    warnings: cart.warnings,
    checkedAt: cart.checkedAt,
    timezone: cart.timezone,
  };
}

export const orderViewOutputSchema = z.object({
  id: z.string(),
  previewId: z.string(),
  restaurantId: z.string(),
  status: orderStatusSchema,
  cancellable: z.boolean(),
  deliveryAddress: z.string(),
  subtotalPaise: z.number().int(),
  subtotalRupees: z.string(),
  deliveryFeePaise: z.number().int(),
  deliveryFeeRupees: z.string(),
  taxPaise: z.number().int(),
  taxRupees: z.string(),
  totalPaise: z.number().int(),
  totalRupees: z.string(),
  etaMinutes: z.number().int(),
  items: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      unitPricePaise: z.number().int(),
      unitPriceRupees: z.string(),
      quantity: z.number().int(),
      lineTotalPaise: z.number().int(),
      lineTotalRupees: z.string(),
    })
  ),
  timeline: z.object({
    placedAt: z.string(),
    acceptedAt: z.string(),
    preparingAt: z.string(),
    outForDeliveryAt: z.string(),
    deliveredAt: z.string(),
    cancelledAt: z.string().nullable(),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type OrderToolOutput = z.infer<typeof orderViewOutputSchema>;

export function toOrderToolOutput(order: OrderView): OrderToolOutput {
  return {
    id: order.id,
    previewId: order.previewId,
    restaurantId: order.restaurantId,
    status: order.status,
    cancellable: order.cancellable,
    deliveryAddress: order.deliveryAddress,
    subtotalPaise: order.subtotalPaise,
    subtotalRupees: formatRupees(order.subtotalPaise),
    deliveryFeePaise: order.deliveryFeePaise,
    deliveryFeeRupees: formatRupees(order.deliveryFeePaise),
    taxPaise: order.taxPaise,
    taxRupees: formatRupees(order.taxPaise),
    totalPaise: order.totalPaise,
    totalRupees: formatRupees(order.totalPaise),
    etaMinutes: order.etaMinutes,
    items: order.items.map((item) => ({
      dishId: item.dishId,
      name: item.name,
      unitPricePaise: item.unitPricePaise,
      unitPriceRupees: formatRupees(item.unitPricePaise),
      quantity: item.quantity,
      lineTotalPaise: item.lineTotalPaise,
      lineTotalRupees: formatRupees(item.lineTotalPaise),
    })),
    timeline: order.timeline,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
