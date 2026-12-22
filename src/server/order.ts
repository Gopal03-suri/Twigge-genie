import type { OrderStatus } from "@/db/schema";
import {
  formatZodError,
  orderIdParamSchema,
  placeOrderSchema,
} from "@/lib/validation";
import { AppError } from "./errors";
import {
  getOrderRepository,
  type OrderItemRecord,
  type OrderRecord,
  type OrderRepository,
  type OrderWithItems,
} from "./order-repo";
import {
  HIGH_VALUE_THRESHOLD_PAISE,
  evaluateCheckoutSnapshot,
} from "./preview";

const MINUTE_MS = 60 * 1000;

export const ORDER_ACCEPTED_AFTER_MS = 1 * MINUTE_MS;
export const ORDER_PREPARING_AFTER_MS = 3 * MINUTE_MS;

export interface OrderTimeline {
  placedAt: string;
  acceptedAt: string;
  preparingAt: string;
  outForDeliveryAt: string;
  deliveredAt: string;
  cancelledAt: string | null;
}

export interface OrderView {
  id: string;
  previewId: string;
  restaurantId: string;
  status: OrderStatus;
  cancellable: boolean;
  deliveryAddress: string;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMinutes: number;
  items: Array<{
    dishId: string;
    name: string;
    unitPricePaise: number;
    quantity: number;
    lineTotalPaise: number;
  }>;
  timeline: OrderTimeline;
  createdAt: string;
  updatedAt: string;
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

function getStageOffsetsMs(etaMinutes: number): {
  acceptedMs: number;
  preparingMs: number;
  outForDeliveryMs: number;
  deliveredMs: number;
} {
  const acceptedMs = ORDER_ACCEPTED_AFTER_MS;
  const preparingMs = ORDER_PREPARING_AFTER_MS;
  const outForDeliveryMs = Math.max(
    5 * MINUTE_MS,
    Math.round(etaMinutes * 0.5 * MINUTE_MS)
  );
  const deliveredMs = Math.max(
    10 * MINUTE_MS,
    Math.round(etaMinutes * MINUTE_MS)
  );
  return { acceptedMs, preparingMs, outForDeliveryMs, deliveredMs };
}

/**
 * Dynamically calculates order status from timestamps (no background worker):
 * PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED.
 * Cancelled orders always remain CANCELLED.
 */
export function computeOrderStatus(
  order: Pick<OrderRecord, "status" | "createdAt" | "etaMinutes" | "cancelledAt">,
  now: Date
): OrderStatus {
  if (order.status === "CANCELLED" || order.cancelledAt !== null) {
    return "CANCELLED";
  }

  const elapsedMs = Math.max(0, now.getTime() - order.createdAt.getTime());
  const { acceptedMs, preparingMs, outForDeliveryMs, deliveredMs } =
    getStageOffsetsMs(order.etaMinutes);

  if (elapsedMs >= deliveredMs) return "DELIVERED";
  if (elapsedMs >= outForDeliveryMs) return "OUT_FOR_DELIVERY";
  if (elapsedMs >= preparingMs) return "PREPARING";
  if (elapsedMs >= acceptedMs) return "ACCEPTED";
  return "PLACED";
}

export function isOrderCancellable(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}

export function buildOrderTimeline(
  order: Pick<OrderRecord, "createdAt" | "etaMinutes" | "cancelledAt">
): OrderTimeline {
  const baseMs = order.createdAt.getTime();
  const { acceptedMs, preparingMs, outForDeliveryMs, deliveredMs } =
    getStageOffsetsMs(order.etaMinutes);

  return {
    placedAt: new Date(baseMs).toISOString(),
    acceptedAt: new Date(baseMs + acceptedMs).toISOString(),
    preparingAt: new Date(baseMs + preparingMs).toISOString(),
    outForDeliveryAt: new Date(baseMs + outForDeliveryMs).toISOString(),
    deliveredAt: new Date(baseMs + deliveredMs).toISOString(),
    cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
  };
}

function toOrderItemView(item: OrderItemRecord) {
  return {
    dishId: item.dishId,
    name: item.dishNameSnapshot,
    unitPricePaise: item.unitPricePaise,
    quantity: item.quantity,
    lineTotalPaise: item.lineTotalPaise,
  };
}

function toOrderView(record: OrderWithItems, now: Date): OrderView {
  const status = computeOrderStatus(record.order, now);
  return {
    id: record.order.id,
    previewId: record.order.previewId,
    restaurantId: record.order.restaurantId,
    status,
    cancellable: isOrderCancellable(status),
    deliveryAddress: record.order.deliveryAddress,
    subtotalPaise: record.order.subtotalPaise,
    deliveryFeePaise: record.order.deliveryFeePaise,
    taxPaise: record.order.taxPaise,
    totalPaise: record.order.totalPaise,
    etaMinutes: record.order.etaMinutes,
    items: record.items.map(toOrderItemView),
    timeline: buildOrderTimeline(record.order),
    createdAt: record.order.createdAt.toISOString(),
    updatedAt: record.order.updatedAt.toISOString(),
  };
}

export function createOrderService(
  orderRepo: OrderRepository = getOrderRepository(),
  nowFn: () => Date = () => new Date()
) {
  return {
    async placeOrder(userId: string, rawInput: unknown): Promise<OrderView> {
      // Zod strips unknown fields (user_id, userId, totalPaise, status, etc.).
      const input = parseOrThrow(placeOrderSchema.safeParse(rawInput));
      const now = nowFn();

      const created = await orderRepo.withTransaction(async (tx) => {
        const preview = await tx.lockPreviewById(input.confirmationId);
        if (!preview || preview.userId !== userId) {
          throw new AppError(
            404,
            "PREVIEW_NOT_FOUND",
            "Confirmation id not found."
          );
        }

        if (preview.status !== "pending") {
          throw new AppError(
            409,
            "PREVIEW_ALREADY_USED",
            "This confirmation id has already been used or is no longer active."
          );
        }

        if (now.getTime() >= preview.expiresAt.getTime()) {
          throw new AppError(
            409,
            "PREVIEW_EXPIRED",
            "This confirmation id has expired. Please preview your order again."
          );
        }

        const profile = await tx.getProfileByUserId(userId);
        if (!profile) {
          throw new AppError(404, "PROFILE_NOT_FOUND", "Profile not found");
        }

        const cartWithItems = await tx.lockCartByUserId(userId);
        if (
          !cartWithItems ||
          cartWithItems.items.length === 0 ||
          cartWithItems.cart.id !== preview.cartId ||
          cartWithItems.cart.version !== preview.cartVersion ||
          cartWithItems.cart.restaurantId !== preview.restaurantId
        ) {
          throw new AppError(
            409,
            "CART_CHANGED",
            "Your cart changed since the preview was created. Please preview again."
          );
        }

        const restaurant = await tx.getRestaurantById(preview.restaurantId);
        const dishes = await tx.listDishesByIds(
          cartWithItems.items.map((item) => item.dishId)
        );

        const evaluated = evaluateCheckoutSnapshot({
          profile,
          cartWithItems,
          restaurant,
          dishes,
          deliveryAddress: preview.deliveryAddress,
          requestMaxTotalPaise: preview.snapshotJson.requestMaxTotalPaise,
          now,
        });

        if (
          evaluated.cartHash !== preview.cartHash ||
          evaluated.totalPaise !== preview.totalPaise
        ) {
          throw new AppError(
            409,
            "CART_CHANGED",
            "Order details changed since the preview was created. Please preview again."
          );
        }

        if (
          evaluated.totalPaise > HIGH_VALUE_THRESHOLD_PAISE &&
          !preview.requiresHighValueConfirm
        ) {
          throw new AppError(
            409,
            "HIGH_VALUE_CONFIRMATION_REQUIRED",
            "Orders above 200000 paise require explicit high-value confirmation."
          );
        }

        await tx.markPreviewStatus(preview.id, "confirmed");

        const orderWithItems = await tx.createOrder({
          userId,
          restaurantId: evaluated.restaurant.id,
          previewId: preview.id,
          idempotencyKey: input.idempotencyKey ?? preview.id,
          deliveryAddress: preview.deliveryAddress,
          subtotalPaise: evaluated.subtotalPaise,
          deliveryFeePaise: evaluated.deliveryFeePaise,
          taxPaise: evaluated.taxPaise,
          totalPaise: evaluated.totalPaise,
          etaMinutes: evaluated.etaMinutes,
          now,
          items: evaluated.items.map((item) => ({
            dishId: item.dishId,
            dishNameSnapshot: item.name,
            unitPricePaise: item.unitPricePaise,
            quantity: item.quantity,
            lineTotalPaise: item.lineTotalPaise,
          })),
        });

        await tx.clearCart(cartWithItems.cart.id, now);
        return orderWithItems;
      });

      return toOrderView(created, now);
    },

    async trackOrder(userId: string, rawOrderId: string): Promise<OrderView> {
      const orderId = parseOrThrow(orderIdParamSchema.safeParse(rawOrderId));
      const found = await orderRepo.getOrderByIdForUser(orderId, userId);
      if (!found) {
        throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
      }
      return toOrderView(found, nowFn());
    },

    async listOrders(userId: string): Promise<OrderView[]> {
      const rows = await orderRepo.listOrdersByUserId(userId);
      const now = nowFn();
      return rows.map((row) => toOrderView(row, now));
    },

    async cancelOrder(userId: string, rawOrderId: string): Promise<OrderView> {
      const orderId = parseOrThrow(orderIdParamSchema.safeParse(rawOrderId));
      const now = nowFn();

      const cancelled = await orderRepo.withTransaction(async (tx) => {
        const existing = await tx.lockOrderByIdForUser(orderId, userId);
        if (!existing) {
          throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
        }

        const currentStatus = computeOrderStatus(existing.order, now);
        if (currentStatus === "CANCELLED") {
          throw new AppError(
            409,
            "ORDER_ALREADY_CANCELLED",
            "This order has already been cancelled."
          );
        }
        if (!isOrderCancellable(currentStatus)) {
          throw new AppError(
            409,
            "ORDER_NOT_CANCELLABLE",
            `Orders in status ${currentStatus} cannot be cancelled.`
          );
        }

        return tx.cancelOrder(existing.order.id, now);
      });

      return toOrderView(cancelled, now);
    },
  };
}

export type OrderService = ReturnType<typeof createOrderService>;

let defaultService: OrderService | undefined;

export function getOrderService(): OrderService {
  if (!defaultService) {
    defaultService = createOrderService();
  }
  return defaultService;
}
