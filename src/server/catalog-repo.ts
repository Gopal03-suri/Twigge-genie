import { asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  dishes,
  restaurants,
  type DishRow,
  type RestaurantRow,
} from "@/db/schema";

export interface CatalogRepository {
  listRestaurantsByCity(city: string): Promise<RestaurantRow[]>;
  getRestaurantById(restaurantId: string): Promise<RestaurantRow | null>;
  getDishById(dishId: string): Promise<DishRow | null>;
  listDishesByIds(dishIds: string[]): Promise<DishRow[]>;
  listDishesByRestaurantIds(restaurantIds: string[]): Promise<DishRow[]>;
  listDishesByRestaurantId(restaurantId: string): Promise<DishRow[]>;
}

export function createPgCatalogRepository(db: Database): CatalogRepository {
  return {
    async listRestaurantsByCity(city) {
      const normalized = city.trim().toLowerCase();
      return db
        .select()
        .from(restaurants)
        .where(eq(sql`lower(${restaurants.city})`, normalized))
        .orderBy(asc(restaurants.id));
    },

    async getRestaurantById(restaurantId) {
      const [row] = await db
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      return row ?? null;
    },

    async getDishById(dishId) {
      const [row] = await db
        .select()
        .from(dishes)
        .where(eq(dishes.id, dishId))
        .limit(1);
      return row ?? null;
    },

    async listDishesByIds(dishIds) {
      if (dishIds.length === 0) {
        return [];
      }
      return db
        .select()
        .from(dishes)
        .where(inArray(dishes.id, dishIds))
        .orderBy(asc(dishes.id));
    },

    async listDishesByRestaurantIds(restaurantIds) {
      if (restaurantIds.length === 0) {
        return [];
      }
      return db
        .select()
        .from(dishes)
        .where(inArray(dishes.restaurantId, restaurantIds))
        .orderBy(asc(dishes.id));
    },

    async listDishesByRestaurantId(restaurantId) {
      return db
        .select()
        .from(dishes)
        .where(eq(dishes.restaurantId, restaurantId))
        .orderBy(asc(dishes.id));
    },
  };
}

let defaultRepo: CatalogRepository | undefined;

export function getCatalogRepository(): CatalogRepository {
  if (!defaultRepo) {
    defaultRepo = createPgCatalogRepository(getDb());
  }
  return defaultRepo;
}
