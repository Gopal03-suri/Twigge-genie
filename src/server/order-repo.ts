import { and, asc, desc, eq, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  cartItems,
  carts,
  dishes,
  orderItems,
  orderPreviews,
  orders,
  profiles,
  restaurants,
  type DishRow,
  type OrderStatus,
  type PreviewStatus,
  type RestaurantRow,
} from "@/db/schema";
import type { UserProfile } from "./auth-repo";
import type { CartWithItems } from "./cart-repo";
import { AppError, isPgUniqueViolation } from "./errors";

export interface OrderPreviewSnapshotItem {
  dishId: string;
  name: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  prepMinutes: number;
}

export interface OrderPreviewSnapshot {
  restaurantId: string;
  restaurantName: string;
  restaurantCuisine: string;
  items: OrderPreviewSnapshotItem[];
  distanceKm: number;
  travelMinutes: number;
  prepMinutes: number;
  requestMaxTotalPaise: number | null;
  effectiveBudgetPaise: number | null;
}

export interface OrderPreviewRecord {
  id: string;
  userId: string;
  cartId: string;
  cartVersion: number;
  restaurantId: string;
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMinutes: number;
  requiresHighValueConfirm: boolean;
  snapshotJson: OrderPreviewSnapshot;
  cartHash: string;
  status: PreviewStatus;
  expiresAt: Date;
  createdAt: Date;
}

export interface OrderRecord {
  id: string;
  userId: string;
  restaurantId: string;
  previewId: string;
  idempotencyKey: string;
  status: OrderStatus;
  deliveryAddress: string;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMinutes: number;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  dishId: string;
  dishNameSnapshot: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
}

export interface OrderWithItems {
  order: OrderRecord;
  items: OrderItemRecord[];
}

export interface CreatePreviewInput {
  userId: string;
  cartId: string;
  cartVersion: number;
  restaurantId: string;
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMinutes: number;
  requiresHighValueConfirm: boolean;
  snapshotJson: OrderPreviewSnapshot;
  cartHash: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface CreateOrderInput {
  userId: string;
  restaurantId: string;
  previewId: string;
  idempotencyKey: string;
  deliveryAddress: string;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMinutes: number;
  now: Date;
  items: Array<{
    dishId: string;
    dishNameSnapshot: string;
    unitPricePaise: number;
    quantity: number;
    lineTotalPaise: number;
  }>;
}

export interface OrderTransaction {
  lockPreviewById(previewId: string): Promise<OrderPreviewRecord | null>;
  markPreviewStatus(previewId: string, status: PreviewStatus): Promise<void>;
  lockCartByUserId(userId: string): Promise<CartWithItems | null>;
  clearCart(cartId: string, now: Date): Promise<void>;
  getProfileByUserId(userId: string): Promise<UserProfile | null>;
  getRestaurantById(restaurantId: string): Promise<RestaurantRow | null>;
  listDishesByIds(dishIds: string[]): Promise<DishRow[]>;
  createOrder(input: CreateOrderInput): Promise<OrderWithItems>;
  lockOrderByIdForUser(
    orderId: string,
    userId: string
  ): Promise<OrderWithItems | null>;
  cancelOrder(orderId: string, now: Date): Promise<OrderWithItems>;
}

export interface OrderRepository {
  createPreview(input: CreatePreviewInput): Promise<OrderPreviewRecord>;
  getOrderByIdForUser(
    orderId: string,
    userId: string
  ): Promise<OrderWithItems | null>;
  listOrdersByUserId(userId: string): Promise<OrderWithItems[]>;
  withTransaction<T>(fn: (tx: OrderTransaction) => Promise<T>): Promise<T>;
}

type DrizzleTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

function toPreviewRecord(
  row: typeof orderPreviews.$inferSelect
): OrderPreviewRecord {
  return {
    ...row,
    snapshotJson: row.snapshotJson as OrderPreviewSnapshot,
  };
}

function makePgOrderTx(tx: DrizzleTx): OrderTransaction {
  return {
    async lockPreviewById(previewId) {
      const [row] = await tx
        .select()
        .from(orderPreviews)
        .where(eq(orderPreviews.id, previewId))
        .for("update")
        .limit(1);
      return row ? toPreviewRecord(row) : null;
    },

    async markPreviewStatus(previewId, status) {
      await tx
        .update(orderPreviews)
        .set({ status })
        .where(eq(orderPreviews.id, previewId));
    },

    async lockCartByUserId(userId) {
      const [cart] = await tx
        .select()
        .from(carts)
        .where(eq(carts.userId, userId))
        .for("update")
        .limit(1);
      if (!cart) return null;

      const items = await tx
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id))
        .orderBy(asc(cartItems.dishId));
      return { cart, items };
    },

    async clearCart(cartId, now) {
      await tx.delete(cartItems).where(eq(cartItems.cartId, cartId));
      await tx
        .update(carts)
        .set({
          restaurantId: null,
          version: sql`${carts.version} + 1`,
          updatedAt: now,
        })
        .where(eq(carts.id, cartId));
    },

    async getProfileByUserId(userId) {
      const [row] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.userId, userId))
        .limit(1);
      return row ?? null;
    },

    async getRestaurantById(restaurantId) {
      const [row] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      return row ?? null;
    },

    async listDishesByIds(dishIds) {
      if (dishIds.length === 0) return [];
      const rows = await tx
        .select()
        .from(dishes)
        .where(
          sql`${dishes.id} IN (${sql.join(
            dishIds.map((id) => sql`${id}`),
            sql`, `
          )})`
        )
        .orderBy(asc(dishes.id));
      return rows;
    },

    async createOrder(input) {
      try {
        const [order] = await tx
          .insert(orders)
          .values({
            userId: input.userId,
            restaurantId: input.restaurantId,
            previewId: input.previewId,
            idempotencyKey: input.idempotencyKey,
            status: "PLACED",
            deliveryAddress: input.deliveryAddress,
            subtotalPaise: input.subtotalPaise,
            deliveryFeePaise: input.deliveryFeePaise,
            taxPaise: input.taxPaise,
            totalPaise: input.totalPaise,
            etaMinutes: input.etaMinutes,
            cancelledAt: null,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .returning();
        if (!order) {
          throw new AppError(500, "ORDER_CREATE_FAILED", "Failed to create order");
        }

        const insertedItems =
          input.items.length > 0
            ? await tx
                .insert(orderItems)
                .values(
                  input.items.map((item) => ({
                    orderId: order.id,
                    dishId: item.dishId,
                    dishNameSnapshot: item.dishNameSnapshot,
                    unitPricePaise: item.unitPricePaise,
                    quantity: item.quantity,
                    lineTotalPaise: item.lineTotalPaise,
                  }))
                )
                .returning()
            : [];

        return {
          order,
          items: insertedItems.sort((a, b) => a.dishId.localeCompare(b.dishId)),
        };
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            "PREVIEW_ALREADY_USED",
            "This confirmation id or idempotency key has already been used."
          );
        }
        throw err;
      }
    },

    async lockOrderByIdForUser(orderId, userId) {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
        .for("update")
        .limit(1);
      if (!order) return null;

      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id))
        .orderBy(asc(orderItems.dishId));
      return { order, items };
    },

    async cancelOrder(orderId, now) {
      const [order] = await tx
        .update(orders)
        .set({
          status: "CANCELLED",
          cancelledAt: now,
          updatedAt: now,
        })
        .where(eq(orders.id, orderId))
        .returning();
      if (!order) {
        throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
      }

      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id))
        .orderBy(asc(orderItems.dishId));
      return { order, items };
    },
  };
}

export function createPgOrderRepository(db: Database): OrderRepository {
  return {
    async createPreview(input) {
      const [row] = await db
        .insert(orderPreviews)
        .values({
          userId: input.userId,
          cartId: input.cartId,
          cartVersion: input.cartVersion,
          restaurantId: input.restaurantId,
          deliveryAddress: input.deliveryAddress,
          deliveryLat: input.deliveryLat,
          deliveryLng: input.deliveryLng,
          subtotalPaise: input.subtotalPaise,
          deliveryFeePaise: input.deliveryFeePaise,
          taxPaise: input.taxPaise,
          totalPaise: input.totalPaise,
          etaMinutes: input.etaMinutes,
          requiresHighValueConfirm: input.requiresHighValueConfirm,
          snapshotJson: input.snapshotJson,
          cartHash: input.cartHash,
          status: "pending",
          expiresAt: input.expiresAt,
          createdAt: input.createdAt,
        })
        .returning();
      if (!row) {
        throw new AppError(
          500,
          "PREVIEW_CREATE_FAILED",
          "Failed to create order preview"
        );
      }
      return toPreviewRecord(row);
    },

    async getOrderByIdForUser(orderId, userId) {
      const [order] = await db
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
        .limit(1);
      if (!order) return null;

      const items = await db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id))
        .orderBy(asc(orderItems.dishId));
      return { order, items };
    },

    async listOrdersByUserId(userId) {
      const rows = await db
        .select()
        .from(orders)
        .where(eq(orders.userId, userId))
        .orderBy(desc(orders.createdAt));
      if (rows.length === 0) return [];

      const orderIds = rows.map((r) => r.id);
      const itemRows = await db
        .select()
        .from(orderItems)
        .where(
          sql`${orderItems.orderId} IN (${sql.join(
            orderIds.map((id) => sql`${id}`),
            sql`, `
          )})`
        )
        .orderBy(asc(orderItems.dishId));

      const itemsByOrder = new Map<string, OrderItemRecord[]>();
      for (const item of itemRows) {
        const list = itemsByOrder.get(item.orderId) ?? [];
        list.push(item);
        itemsByOrder.set(item.orderId, list);
      }

      return rows.map((order) => ({
        order,
        items: itemsByOrder.get(order.id) ?? [],
      }));
    },

    async withTransaction(fn) {
      return db.transaction(async (tx) => fn(makePgOrderTx(tx)));
    },
  };
}

let defaultRepo: OrderRepository | undefined;

export function getOrderRepository(): OrderRepository {
  if (!defaultRepo) {
    defaultRepo = createPgOrderRepository(getDb());
  }
  return defaultRepo;
}
