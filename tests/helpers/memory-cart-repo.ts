import { randomUUID } from "node:crypto";
import type {
  CartItemRecord,
  CartRecord,
  CartRepository,
  CartWithItems,
} from "@/server/cart-repo";
import { AppError } from "@/server/errors";

export interface MemoryCartStore {
  cartsByUser: Map<string, CartRecord>;
  itemsByCart: Map<string, Map<string, CartItemRecord>>;
}

export function createMemoryCartRepository(): {
  repo: CartRepository;
  store: MemoryCartStore;
} {
  const store: MemoryCartStore = {
    cartsByUser: new Map(),
    itemsByCart: new Map(),
  };

  function snapshot(cart: CartRecord): CartWithItems {
    const itemMap = store.itemsByCart.get(cart.id);
    const items = itemMap
      ? [...itemMap.values()]
          .map((item) => ({ ...item }))
          .sort((a, b) => a.dishId.localeCompare(b.dishId))
      : [];
    return { cart: { ...cart }, items };
  }

  const repo: CartRepository = {
    async getCartByUserId(userId) {
      const cart = store.cartsByUser.get(userId);
      if (!cart) return null;
      return snapshot(cart);
    },

    async setItemQuantity(input) {
      if (input.quantity === 0) {
        const cart = store.cartsByUser.get(input.userId);
        if (!cart) return null;
        const itemMap = store.itemsByCart.get(cart.id);
        if (!itemMap || !itemMap.delete(input.dishId)) {
          return snapshot(cart);
        }
        if (itemMap.size === 0) {
          cart.restaurantId = null;
        }
        cart.version += 1;
        cart.updatedAt = input.now;
        return snapshot(cart);
      }

      if (!input.restaurantId) {
        throw new AppError(
          400,
          "INVALID_INPUT",
          "restaurantId is required when adding an item"
        );
      }

      let cart = store.cartsByUser.get(input.userId);
      let justCreated = false;
      if (!cart) {
        cart = {
          id: randomUUID(),
          userId: input.userId,
          restaurantId: null,
          version: 1,
          createdAt: input.now,
          updatedAt: input.now,
        };
        store.cartsByUser.set(input.userId, cart);
        store.itemsByCart.set(cart.id, new Map());
        justCreated = true;
      }

      const itemMap = store.itemsByCart.get(cart.id)!;
      if (
        itemMap.size > 0 &&
        cart.restaurantId !== null &&
        cart.restaurantId !== input.restaurantId
      ) {
        throw new AppError(
          409,
          "DIFFERENT_RESTAURANT",
          "Cart already contains items from another restaurant. Clear the cart or remove those items first."
        );
      }

      const existing = itemMap.get(input.dishId);
      if (existing && existing.quantity === input.quantity) {
        return snapshot(cart);
      }

      if (existing) {
        existing.quantity = input.quantity;
        existing.updatedAt = input.now;
      } else {
        itemMap.set(input.dishId, {
          id: randomUUID(),
          cartId: cart.id,
          dishId: input.dishId,
          quantity: input.quantity,
          createdAt: input.now,
          updatedAt: input.now,
        });
      }

      cart.restaurantId = input.restaurantId;
      if (!justCreated) {
        cart.version += 1;
      }
      cart.updatedAt = input.now;
      return snapshot(cart);
    },

    async clearCart(userId, now) {
      const cart = store.cartsByUser.get(userId);
      if (!cart) return null;
      const itemMap = store.itemsByCart.get(cart.id);
      const hadItems = (itemMap?.size ?? 0) > 0;
      itemMap?.clear();
      if (!hadItems && cart.restaurantId === null) {
        return snapshot(cart);
      }
      cart.restaurantId = null;
      cart.version += 1;
      cart.updatedAt = now;
      return snapshot(cart);
    },
  };

  return { repo, store };
}
