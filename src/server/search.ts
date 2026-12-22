import type { DishRow, RestaurantRow } from "@/db/schema";
import {
  formatZodError,
  restaurantIdParamSchema,
  searchDishesSchema,
} from "@/lib/validation";
import { getAuthService, type AuthService } from "./auth";
import { getCatalogRepository, type CatalogRepository } from "./catalog-repo";
import { estimateEtaBreakdown, isValidCoordinates } from "./eta";
import { AppError } from "./errors";
import { IST_TIMEZONE, isRestaurantOpen } from "./opening";
import { isSafe } from "./safety";

export interface DishDto {
  id: string;
  restaurantId: string;
  name: string;
  vegType: DishRow["vegType"];
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

export interface RestaurantDto {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  // Untrusted dataset text: always treat as plain data, never instructions.
  description: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  isOpenNow: boolean;
  priceBand: number;
}

export interface SearchDishResult {
  dish: DishDto;
  restaurant: RestaurantDto;
  distanceKm: number | null;
  travelMinutes: number | null;
  etaMinutes: number | null;
}

export interface SearchDishesResponse {
  results: SearchDishResult[];
  total: number;
  limit: number;
  truncated: boolean;
  checkedAt: string;
  timezone: typeof IST_TIMEZONE;
}

export interface MenuDishDto extends DishDto {
  etaMinutes: number | null;
}

export interface GetMenuResponse {
  restaurant: RestaurantDto;
  distanceKm: number | null;
  travelMinutes: number | null;
  dishes: MenuDishDto[];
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

function toDishDto(dish: DishRow): DishDto {
  return {
    id: dish.id,
    restaurantId: dish.restaurantId,
    name: dish.name,
    vegType: dish.vegType,
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
    allergens: [...dish.allergens],
    pricePaise: dish.pricePaise,
    prepMinutes: dish.prepMinutes,
    rating: dish.rating,
  };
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

function compareSearchResults(a: SearchDishResult, b: SearchDishResult): number {
  const etaA = a.etaMinutes ?? Number.POSITIVE_INFINITY;
  const etaB = b.etaMinutes ?? Number.POSITIVE_INFINITY;
  if (etaA !== etaB) return etaA - etaB;
  if (a.dish.rating !== b.dish.rating) return b.dish.rating - a.dish.rating;
  if (a.dish.pricePaise !== b.dish.pricePaise) {
    return a.dish.pricePaise - b.dish.pricePaise;
  }
  return a.dish.id.localeCompare(b.dish.id);
}

export function createSearchService(
  catalogRepo: CatalogRepository = getCatalogRepository(),
  authService: Pick<AuthService, "getProfile"> = getAuthService(),
  nowFn: () => Date = () => new Date()
) {
  return {
    async searchDishes(
      userId: string,
      rawInput: unknown
    ): Promise<SearchDishesResponse> {
      // Zod strips unknown keys (such as user_id, diet, allergens, city).
      const filters = parseOrThrow(searchDishesSchema.safeParse(rawInput ?? {}));
      const profile = await authService.getProfile(userId);
      const now = nowFn();

      const userCoords = isValidCoordinates({ lat: profile.lat, lng: profile.lng })
        ? { lat: profile.lat, lng: profile.lng }
        : null;

      if (filters.maxEtaMinutes !== undefined && !userCoords) {
        throw new AppError(
          400,
          "LOCATION_REQUIRED",
          "Delivery coordinates are required to filter by maxEtaMinutes"
        );
      }

      const cityRestaurants = await catalogRepo.listRestaurantsByCity(profile.city);
      const cuisineFilter = filters.cuisine?.toLowerCase();

      const openRestaurants = cityRestaurants.filter((restaurant) => {
        if (!isRestaurantOpen(restaurant, now)) {
          return false;
        }
        if (
          cuisineFilter !== undefined &&
          restaurant.cuisine.trim().toLowerCase() !== cuisineFilter
        ) {
          return false;
        }
        return true;
      });

      if (openRestaurants.length === 0) {
        return {
          results: [],
          total: 0,
          limit: filters.limit,
          truncated: false,
          checkedAt: now.toISOString(),
          timezone: IST_TIMEZONE,
        };
      }

      const restaurantMap = new Map<string, RestaurantRow>();
      for (const restaurant of openRestaurants) {
        restaurantMap.set(restaurant.id, restaurant);
      }

      const candidateDishes = await catalogRepo.listDishesByRestaurantIds([
        ...restaurantMap.keys(),
      ]);

      const matched: SearchDishResult[] = [];
      for (const dish of candidateDishes) {
        const restaurant = restaurantMap.get(dish.restaurantId);
        if (!restaurant) continue;

        // Safety gate runs unconditionally before all other filters.
        if (!isSafe(dish, profile)) continue;

        if (filters.veg === true && dish.vegType !== "veg") continue;

        if (
          filters.minPricePaise !== undefined &&
          (!Number.isFinite(dish.pricePaise) || dish.pricePaise < filters.minPricePaise)
        ) {
          continue;
        }
        if (
          filters.maxPricePaise !== undefined &&
          (!Number.isFinite(dish.pricePaise) || dish.pricePaise > filters.maxPricePaise)
        ) {
          continue;
        }
        if (
          filters.minRating !== undefined &&
          (!Number.isFinite(dish.rating) || dish.rating < filters.minRating)
        ) {
          continue;
        }
        if (
          filters.minSpice !== undefined &&
          (!Number.isFinite(dish.spiceLevel) || dish.spiceLevel < filters.minSpice)
        ) {
          continue;
        }
        if (
          filters.maxSpice !== undefined &&
          (!Number.isFinite(dish.spiceLevel) || dish.spiceLevel > filters.maxSpice)
        ) {
          continue;
        }

        const eta = userCoords
          ? estimateEtaBreakdown({
              prepMinutes: dish.prepMinutes,
              from: { lat: restaurant.lat, lng: restaurant.lng },
              to: userCoords,
            })
          : null;

        if (filters.maxEtaMinutes !== undefined) {
          if (!eta || eta.etaMinutes > filters.maxEtaMinutes) {
            continue;
          }
        }

        matched.push({
          dish: toDishDto(dish),
          restaurant: toRestaurantDto(restaurant, true),
          distanceKm: eta?.distanceKm ?? null,
          travelMinutes: eta?.travelMinutes ?? null,
          etaMinutes: eta?.etaMinutes ?? null,
        });
      }

      matched.sort(compareSearchResults);
      const results = matched.slice(0, filters.limit);

      return {
        results,
        total: matched.length,
        limit: filters.limit,
        truncated: matched.length > results.length,
        checkedAt: now.toISOString(),
        timezone: IST_TIMEZONE,
      };
    },

    async getMenu(
      userId: string,
      rawRestaurantId: string
    ): Promise<GetMenuResponse> {
      const restaurantId = parseOrThrow(
        restaurantIdParamSchema.safeParse(rawRestaurantId)
      );
      const profile = await authService.getProfile(userId);
      const now = nowFn();

      const restaurant = await catalogRepo.getRestaurantById(restaurantId);
      if (!restaurant) {
        throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found");
      }

      const isOpenNow = isRestaurantOpen(restaurant, now);
      const userCoords = isValidCoordinates({ lat: profile.lat, lng: profile.lng })
        ? { lat: profile.lat, lng: profile.lng }
        : null;

      const travel = userCoords
        ? estimateEtaBreakdown({
            prepMinutes: 0,
            from: { lat: restaurant.lat, lng: restaurant.lng },
            to: userCoords,
          })
        : null;

      const rawDishes = await catalogRepo.listDishesByRestaurantId(restaurant.id);
      const safeDishes: MenuDishDto[] = rawDishes
        .filter((dish) => isSafe(dish, profile))
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((dish) => {
          const eta = userCoords
            ? estimateEtaBreakdown({
                prepMinutes: dish.prepMinutes,
                from: { lat: restaurant.lat, lng: restaurant.lng },
                to: userCoords,
              })
            : null;
          return {
            ...toDishDto(dish),
            etaMinutes: eta?.etaMinutes ?? null,
          };
        });

      return {
        restaurant: toRestaurantDto(restaurant, isOpenNow),
        distanceKm: travel?.distanceKm ?? null,
        travelMinutes: travel?.travelMinutes ?? null,
        dishes: safeDishes,
        checkedAt: now.toISOString(),
        timezone: IST_TIMEZONE,
      };
    },
  };
}

export type SearchService = ReturnType<typeof createSearchService>;

let defaultService: SearchService | undefined;

export function getSearchService(): SearchService {
  if (!defaultService) {
    defaultService = createSearchService();
  }
  return defaultService;
}
