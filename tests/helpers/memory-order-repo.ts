import { randomUUID } from "node:crypto";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { AppError } from "@/server/errors";
import type {
  OrderItemRecord,
  OrderPreviewRecord,
  OrderRecord,
  OrderRepository,
  OrderTransaction,
  OrderWithItems,
} from "@/server/order-repo";
import type { MemoryAuthStore } from "./memory-auth-repo";
import type { MemoryCartStore } from "./memory-cart-repo";

export interface MemoryOrderStore {
  previews: Map<string, OrderPreviewRecord>;
  orders: Map<string, OrderRecord>;
  orderItems: Map<string, OrderItemRecord[]>;
}

function cloneOrderWithItems(
  order: OrderRecord,
  items: OrderItemRecord[]
): OrderWithItems {
  return {
    order: { ...order },
    items: items.map((item) => ({ ...item })),
  };
}

export function createMemoryOrderRepository(deps: {
  authStore: MemoryAuthStore;
  cartStore: MemoryCartStore;
  getRestaurants: () => RestaurantRow[];
  getDishes: () => DishRow[];
}): {
  repo: OrderRepository;
  store: MemoryOrderStore;
} {
  const store: MemoryOrderStore = {
    previews: new Map(),
    orders: new Map(),
    orderItems: new Map(),
  };

  // Serialize in-memory transactions just like Postgres SELECT ... FOR UPDATE locks.
  let txChain: Promise<void> = Promise.resolve();

  function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const result = txChain.then(fn, fn);
    txChain = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  const repo: OrderRepository = {
    async createPreview(input) {
      const preview: OrderPreviewRecord = {
        id: randomUUID(),
        ...input,
        status: "pending",
      };
      store.previews.set(preview.id, preview);
      return { ...preview };
    },

    async getOrderByIdForUser(orderId, userId) {
      const order = store.orders.get(orderId);
      if (!order || order.userId !== userId) return null;
      return cloneOrderWithItems(order, store.orderItems.get(order.id) ?? []);
    },

    async listOrdersByUserId(userId) {
      return [...store.orders.values()]
        .filter((order) => order.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((order) =>
          cloneOrderWithItems(order, store.orderItems.get(order.id) ?? [])
        );
    },

    async withTransaction(fn) {
      return runSerialized(async () => {
        // Record undo closures so any thrown error rolls back atomically.
        const undo: Array<() => void> = [];

        const tx: OrderTransaction = {
          async lockPreviewById(previewId) {
            const found = store.previews.get(previewId);
            return found ? { ...found } : null;
          },

          async markPreviewStatus(previewId, status) {
            const preview = store.previews.get(previewId);
            if (!preview) return;
            const prevStatus = preview.status;
            undo.push(() => {
              preview.status = prevStatus;
            });
            preview.status = status;
          },

          async lockCartByUserId(userId) {
            const cart = deps.cartStore.cartsByUser.get(userId);
            if (!cart) return null;
            const itemMap = deps.cartStore.itemsByCart.get(cart.id);
            const items = itemMap
              ? [...itemMap.values()]
                  .map((item) => ({ ...item }))
                  .sort((a, b) => a.dishId.localeCompare(b.dishId))
              : [];
            return { cart: { ...cart }, items };
          },

          async clearCart(cartId, now) {
            const cart = [...deps.cartStore.cartsByUser.values()].find(
              (c) => c.id === cartId
            );
            if (!cart) return;
            const prevRestaurantId = cart.restaurantId;
            const prevVersion = cart.version;
            const prevUpdatedAt = cart.updatedAt;
            const prevItems = new Map(deps.cartStore.itemsByCart.get(cart.id));

            undo.push(() => {
              cart.restaurantId = prevRestaurantId;
              cart.version = prevVersion;
              cart.updatedAt = prevUpdatedAt;
              deps.cartStore.itemsByCart.set(cart.id, prevItems);
            });

            deps.cartStore.itemsByCart.set(cart.id, new Map());
            cart.restaurantId = null;
            cart.version += 1;
            cart.updatedAt = now;
          },

          async getProfileByUserId(userId) {
            const profile = deps.authStore.profiles.get(userId);
            return profile ? { ...profile, allergens: [...profile.allergens] } : null;
          },

          async getRestaurantById(restaurantId) {
            const found = deps
              .getRestaurants()
              .find((r) => r.id === restaurantId);
            return found ? { ...found } : null;
          },

          async listDishesByIds(dishIds) {
            const wanted = new Set(dishIds);
            return deps
              .getDishes()
              .filter((d) => wanted.has(d.id))
              .map((d) => ({ ...d, allergens: [...d.allergens] }))
              .sort((a, b) => a.id.localeCompare(b.id));
          },

          async createOrder(input) {
            for (const existing of store.orders.values()) {
              if (
                existing.previewId === input.previewId ||
                (existing.userId === input.userId &&
                  existing.idempotencyKey === input.idempotencyKey)
              ) {
                throw new AppError(
                  409,
                  "PREVIEW_ALREADY_USED",
                  "This confirmation id or idempotency key has already been used."
                );
              }
            }

            const order: OrderRecord = {
              id: randomUUID(),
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
            };
            const items: OrderItemRecord[] = input.items
              .map((item) => ({
                id: randomUUID(),
                orderId: order.id,
                dishId: item.dishId,
                dishNameSnapshot: item.dishNameSnapshot,
                unitPricePaise: item.unitPricePaise,
                quantity: item.quantity,
                lineTotalPaise: item.lineTotalPaise,
              }))
              .sort((a, b) => a.dishId.localeCompare(b.dishId));

            undo.push(() => {
              store.orders.delete(order.id);
              store.orderItems.delete(order.id);
            });

            store.orders.set(order.id, order);
            store.orderItems.set(order.id, items);
            return cloneOrderWithItems(order, items);
          },

          async lockOrderByIdForUser(orderId, userId) {
            const order = store.orders.get(orderId);
            if (!order || order.userId !== userId) return null;
            return cloneOrderWithItems(order, store.orderItems.get(order.id) ?? []);
          },

          async cancelOrder(orderId, now) {
            const order = store.orders.get(orderId);
            if (!order) {
              throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
            }
            const prevStatus = order.status;
            const prevCancelledAt = order.cancelledAt;
            const prevUpdatedAt = order.updatedAt;
            undo.push(() => {
              order.status = prevStatus;
              order.cancelledAt = prevCancelledAt;
              order.updatedAt = prevUpdatedAt;
            });

            order.status = "CANCELLED";
            order.cancelledAt = now;
            order.updatedAt = now;
            return cloneOrderWithItems(order, store.orderItems.get(order.id) ?? []);
          },
        };

        try {
          return await fn(tx);
        } catch (err) {
          for (let i = undo.length - 1; i >= 0; i--) {
            undo[i]!();
          }
          throw err;
        }
      });
    },
  };

  return { repo, store };
}
