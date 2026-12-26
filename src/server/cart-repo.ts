import { and, asc, eq, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { cartItems, carts } from "@/db/schema";
import { AppError } from "./errors";

export interface CartRecord {
  id: string;
  userId: string;
  restaurantId: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CartItemRecord {
  id: string;
  cartId: string;
  dishId: string;
  quantity: number;
  addedBy?: string;
  addedByGuestId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CartWithItems {
  cart: CartRecord;
  items: CartItemRecord[];
}

export interface CartRepository {
  getCartByUserId(userId: string): Promise<CartWithItems | null>;

  /**
   * Ensures a cart row exists for the user and returns its id.
   */
  ensureCartForUser(userId: string, now: Date): Promise<CartRecord>;

  /**
   * Sets a dish quantity in the user's single active cart.
   * quantity === 0 removes the item (clearing restaurantId when empty).
   * Raises cart.version whenever the cart state actually changes.
   * Throws 409 DIFFERENT_RESTAURANT when adding a dish from a second restaurant.
   * Throws 403 NOT_ITEM_OWNER when requireGuestOwner is set and the existing item
   * belongs to the host or another guest.
   */
  setItemQuantity(input: {
    userId: string;
    dishId: string;
    restaurantId: string | null;
    quantity: number;
    addedBy?: string;
    addedByGuestId?: string | null;
    requireGuestOwner?: string;
    now: Date;
  }): Promise<CartWithItems | null>;

  /**
   * Clears all items from the user's cart and resets restaurantId to null.
   * Raises cart.version if the cart had items or a restaurant assigned.
   */
  clearCart(userId: string, now: Date): Promise<CartWithItems | null>;
}

export function createPgCartRepository(db: Database): CartRepository {
  return {
    async getCartByUserId(userId) {
      const [cart] = await db
        .select()
        .from(carts)
        .where(eq(carts.userId, userId))
        .limit(1);
      if (!cart) return null;

      const items = await db
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id))
        .orderBy(asc(cartItems.dishId));
      return { cart, items };
    },

    async ensureCartForUser(userId, now) {
      await db
        .insert(carts)
        .values({
          userId,
          restaurantId: null,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: carts.userId });
      const [cart] = await db
        .select()
        .from(carts)
        .where(eq(carts.userId, userId))
        .limit(1);
      if (!cart) {
        throw new AppError(500, "CART_LOAD_FAILED", "Failed to load cart");
      }
      return cart;
    },

    async setItemQuantity(input) {
      return db.transaction(async (tx) => {
        if (input.quantity === 0) {
          const [cart] = await tx
            .select()
            .from(carts)
            .where(eq(carts.userId, input.userId))
            .for("update")
            .limit(1);
          if (!cart) return null;

          if (input.requireGuestOwner !== undefined) {
            const [existing] = await tx
              .select()
              .from(cartItems)
              .where(
                and(
                  eq(cartItems.cartId, cart.id),
                  eq(cartItems.dishId, input.dishId)
                )
              )
              .limit(1);
            if (!existing) {
              throw new AppError(404, "ITEM_NOT_FOUND", "Item not found in cart.");
            }
            if (existing.addedByGuestId !== input.requireGuestOwner) {
              throw new AppError(
                403,
                "NOT_ITEM_OWNER",
                "Guests can only remove items they added."
              );
            }
          }

          const deleted = await tx
            .delete(cartItems)
            .where(
              and(
                eq(cartItems.cartId, cart.id),
                eq(cartItems.dishId, input.dishId)
              )
            )
            .returning({ id: cartItems.id });

          const remaining = await tx
            .select()
            .from(cartItems)
            .where(eq(cartItems.cartId, cart.id))
            .orderBy(asc(cartItems.dishId));

          if (deleted.length === 0) {
            return { cart, items: remaining };
          }

          const nextRestaurantId =
            remaining.length === 0 ? null : cart.restaurantId;
          const [updatedCart] = await tx
            .update(carts)
            .set({
              restaurantId: nextRestaurantId,
              version: sql`${carts.version} + 1`,
              updatedAt: input.now,
            })
            .where(eq(carts.id, cart.id))
            .returning();
          if (!updatedCart) {
            throw new AppError(500, "CART_UPDATE_FAILED", "Failed to update cart");
          }
          return { cart: updatedCart, items: remaining };
        }

        if (!input.restaurantId) {
          throw new AppError(400, "INVALID_INPUT", "restaurantId is required when adding an item");
        }

        // Ensure the single active cart row for this user exists before locking it.
        const createdCarts = await tx
          .insert(carts)
          .values({
            userId: input.userId,
            restaurantId: null,
            version: 1,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .onConflictDoNothing({ target: carts.userId })
          .returning({ id: carts.id });
        const justCreated = createdCarts.length > 0;

        const [cart] = await tx
          .select()
          .from(carts)
          .where(eq(carts.userId, input.userId))
          .for("update")
          .limit(1);
        if (!cart) {
          throw new AppError(500, "CART_LOAD_FAILED", "Failed to load cart");
        }

        const existingItems = await tx
          .select()
          .from(cartItems)
          .where(eq(cartItems.cartId, cart.id))
          .orderBy(asc(cartItems.dishId));

        if (
          existingItems.length > 0 &&
          cart.restaurantId !== null &&
          cart.restaurantId !== input.restaurantId
        ) {
          throw new AppError(
            409,
            "DIFFERENT_RESTAURANT",
            "Cart already contains items from another restaurant. Clear the cart or remove those items first."
          );
        }

        const existingItem = existingItems.find(
          (item) => item.dishId === input.dishId
        );
        if (
          input.requireGuestOwner !== undefined &&
          existingItem &&
          existingItem.addedByGuestId !== input.requireGuestOwner
        ) {
          throw new AppError(
            403,
            "NOT_ITEM_OWNER",
            "This dish was already added by someone else in the group order."
          );
        }
        if (existingItem && existingItem.quantity === input.quantity) {
          return { cart, items: existingItems };
        }

        const nextAddedBy =
          input.addedBy ?? existingItem?.addedBy ?? "Host";
        const nextAddedByGuestId =
          input.addedByGuestId !== undefined
            ? input.addedByGuestId
            : existingItem?.addedByGuestId ?? null;

        await tx
          .insert(cartItems)
          .values({
            cartId: cart.id,
            dishId: input.dishId,
            quantity: input.quantity,
            addedBy: nextAddedBy,
            addedByGuestId: nextAddedByGuestId,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .onConflictDoUpdate({
            target: [cartItems.cartId, cartItems.dishId],
            set: {
              quantity: input.quantity,
              addedBy: nextAddedBy,
              addedByGuestId: nextAddedByGuestId,
              updatedAt: input.now,
            },
          });

        const [updatedCart] = await tx
          .update(carts)
          .set({
            restaurantId: input.restaurantId,
            version: justCreated ? cart.version : sql`${carts.version} + 1`,
            updatedAt: input.now,
          })
          .where(eq(carts.id, cart.id))
          .returning();
        if (!updatedCart) {
          throw new AppError(500, "CART_UPDATE_FAILED", "Failed to update cart");
        }

        const items = await tx
          .select()
          .from(cartItems)
          .where(eq(cartItems.cartId, cart.id))
          .orderBy(asc(cartItems.dishId));
        return { cart: updatedCart, items };
      });
    },

    async clearCart(userId, now) {
      return db.transaction(async (tx) => {
        const [cart] = await tx
          .select()
          .from(carts)
          .where(eq(carts.userId, userId))
          .for("update")
          .limit(1);
        if (!cart) return null;

        const deleted = await tx
          .delete(cartItems)
          .where(eq(cartItems.cartId, cart.id))
          .returning({ id: cartItems.id });

        if (deleted.length === 0 && cart.restaurantId === null) {
          return { cart, items: [] };
        }

        const [updatedCart] = await tx
          .update(carts)
          .set({
            restaurantId: null,
            version: sql`${carts.version} + 1`,
            updatedAt: now,
          })
          .where(eq(carts.id, cart.id))
          .returning();
        if (!updatedCart) {
          throw new AppError(500, "CART_CLEAR_FAILED", "Failed to clear cart");
        }
        return { cart: updatedCart, items: [] };
      });
    },
  };
}

let defaultRepo: CartRepository | undefined;

export function getCartRepository(): CartRepository {
  if (!defaultRepo) {
    defaultRepo = createPgCartRepository(getDb());
  }
  return defaultRepo;
}
