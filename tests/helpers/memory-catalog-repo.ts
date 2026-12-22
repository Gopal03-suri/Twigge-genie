import type { DishRow, RestaurantRow } from "@/db/schema";
import type { CatalogRepository } from "@/server/catalog-repo";

export function createMemoryCatalogRepository(
  initialRestaurants: RestaurantRow[] = [],
  initialDishes: DishRow[] = []
): CatalogRepository {
  const restaurants = new Map<string, RestaurantRow>(
    initialRestaurants.map((r) => [r.id, { ...r }])
  );
  const dishes = new Map<string, DishRow>(
    initialDishes.map((d) => [d.id, { ...d }])
  );

  return {
    async listRestaurantsByCity(city) {
      const normalized = city.trim().toLowerCase();
      return [...restaurants.values()]
        .filter((r) => r.city.trim().toLowerCase() === normalized)
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    async getRestaurantById(restaurantId) {
      const found = restaurants.get(restaurantId);
      return found ? { ...found } : null;
    },

    async getDishById(dishId) {
      const found = dishes.get(dishId);
      return found ? { ...found } : null;
    },

    async listDishesByIds(dishIds) {
      const allowed = new Set(dishIds);
      return [...dishes.values()]
        .filter((d) => allowed.has(d.id))
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    async listDishesByRestaurantIds(restaurantIds) {
      const allowed = new Set(restaurantIds);
      return [...dishes.values()]
        .filter((d) => allowed.has(d.restaurantId))
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    async listDishesByRestaurantId(restaurantId) {
      return [...dishes.values()]
        .filter((d) => d.restaurantId === restaurantId)
        .sort((a, b) => a.id.localeCompare(b.id));
    },
  };
}
