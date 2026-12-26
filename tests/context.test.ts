import { describe, expect, it, vi } from "vitest";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { createAuthService } from "@/server/auth";
import {
  WEATHER_CACHE_TTL_MS,
  buildSuggestionHints,
  createContextService,
  createWeatherFetcher,
  getMealSlot,
} from "@/server/context";
import { createSearchService } from "@/server/search";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCatalogRepository } from "./helpers/memory-catalog-repo";

/** Converts an Asia/Kolkata wall-clock time (YYYY-MM-DD HH:mm) into a UTC Date. */
function ist(hour: number, minute: number): Date {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return new Date(`2026-12-25T${hh}:${mm}:00+05:30`);
}

const RESTAURANTS: RestaurantRow[] = [
  {
    id: "r_open_day",
    name: "Daytime Kitchen",
    city: "Bengaluru",
    cuisine: "North Indian",
    description: "Open all day",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.5,
    openHours: "06:00-23:59",
    openTimeMinutes: 6 * 60,
    closeTimeMinutes: 23 * 60 + 59,
    isOpen: true,
    priceBand: 2,
  },
  {
    id: "r_open_night",
    name: "Night Owl Cafe",
    city: "Bengaluru",
    cuisine: "Cafe",
    description: "Open late",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.6,
    openHours: "11:00-02:00",
    openTimeMinutes: 11 * 60,
    closeTimeMinutes: 2 * 60,
    isOpen: true,
    priceBand: 2,
  },
  {
    id: "r_closed",
    name: "Closed Diner",
    city: "Bengaluru",
    cuisine: "Indian",
    description: "Always closed",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.9,
    openHours: "00:00-23:59",
    openTimeMinutes: 0,
    closeTimeMinutes: 23 * 60 + 59,
    isOpen: false,
    priceBand: 1,
  },
];

const DISHES: DishRow[] = [
  {
    id: "d_lunch_thali",
    restaurantId: "r_open_night",
    name: "Paneer Biryani Thali",
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 3,
    allergens: [],
    pricePaise: 22000,
    prepMinutes: 15,
    rating: 4.7,
  },
  {
    id: "d_late_burger",
    restaurantId: "r_open_night",
    name: "Crispy Veg Burger & Fries",
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 18000,
    prepMinutes: 15,
    rating: 4.5,
  },
  {
    id: "d_soup",
    restaurantId: "r_open_night",
    name: "Hot Tomato Soup",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 14000,
    prepMinutes: 15,
    rating: 4.4,
  },
  {
    id: "d_unsafe_allergen",
    restaurantId: "r_open_night",
    name: "Peanut Noodles Bowl",
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 3,
    allergens: ["peanut"],
    pricePaise: 12000,
    prepMinutes: 10,
    rating: 5.0,
  },
  {
    id: "d_unsafe_diet",
    restaurantId: "r_open_night",
    name: "Chicken Biryani",
    vegType: "nonveg",
    jainFriendly: false,
    spiceLevel: 3,
    allergens: [],
    pricePaise: 15000,
    prepMinutes: 10,
    rating: 5.0,
  },
  {
    id: "d_over_budget",
    restaurantId: "r_open_night",
    name: "Royal Gold Biryani Thali",
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 60000,
    prepMinutes: 10,
    rating: 5.0,
  },
  {
    id: "d_closed_dish",
    restaurantId: "r_closed",
    name: "Closed Biryani Thali",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 10000,
    prepMinutes: 5,
    rating: 5.0,
  },
];

describe("getMealSlot boundaries (Asia/Kolkata)", () => {
  it("maps every boundary minute correctly", () => {
    expect(getMealSlot(ist(0, 0))).toBe("late night");
    expect(getMealSlot(ist(5, 59))).toBe("late night");
    expect(getMealSlot(ist(6, 0))).toBe("breakfast");
    expect(getMealSlot(ist(10, 59))).toBe("breakfast");
    expect(getMealSlot(ist(11, 0))).toBe("lunch");
    expect(getMealSlot(ist(15, 59))).toBe("lunch");
    expect(getMealSlot(ist(16, 0))).toBe("snack");
    expect(getMealSlot(ist(18, 59))).toBe("snack");
    expect(getMealSlot(ist(19, 0))).toBe("dinner");
    expect(getMealSlot(ist(22, 59))).toBe("dinner");
    expect(getMealSlot(ist(23, 0))).toBe("late night");
  });
});

describe("weather fetcher and hints", () => {
  it("keeps only temperature and rain, caches for 30 minutes, and skips failures silently", async () => {
    let nowMs = ist(13, 0).getTime();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          latitude: 12.97,
          extra_field: "ignored",
          current: {
            time: "2026-12-25T13:00",
            temperature_2m: 16.5,
            rain: 2.4,
            wind_speed_10m: 15,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const fetcher = createWeatherFetcher({
      fetchFn: fetchMock,
      nowFn: () => new Date(nowMs),
    });

    const first = await fetcher.getWeather(12.9716, 77.5946);
    expect(first).toEqual({ temperatureC: 16.5, rainMm: 2.4 });
    expect(Object.keys(first!)).toEqual(["temperatureC", "rainMm"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within 30 minutes -> served from cache.
    nowMs += WEATHER_CACHE_TTL_MS - 1000;
    const cached = await fetcher.getWeather(12.9716, 77.5946);
    expect(cached).toEqual({ temperatureC: 16.5, rainMm: 2.4 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past 30 minutes -> re-fetches, and failure returns null silently.
    nowMs += 2000;
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    const failed = await fetcher.getWeather(12.9716, 77.5946);
    expect(failed).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // HTTP error -> null silently.
    fetchMock.mockResolvedValueOnce(new Response("err", { status: 503 }));
    expect(await fetcher.getWeather(12.9716, 77.5946)).toBeNull();
  });

  it("maps rain/cold to hot food & soup and hot day to cold drinks & light food", () => {
    expect(
      buildSuggestionHints("lunch", { temperatureC: 28, rainMm: 1.5 }).hints
    ).toEqual(["lunch", "hot food", "soup"]);
    expect(
      buildSuggestionHints("dinner", { temperatureC: 15, rainMm: 0 }).hints
    ).toEqual(["dinner", "hot food", "soup"]);
    expect(
      buildSuggestionHints("lunch", { temperatureC: 35, rainMm: 0 }).hints
    ).toEqual(["lunch", "cold drinks", "light food"]);
    expect(buildSuggestionHints("snack", null).hints).toEqual(["snack"]);
  });
});

describe("context suggestions service", () => {
  async function setupAtClock(clock: Date, weatherResult: { temperatureC: number; rainMm: number } | null) {
    const authMem = createMemoryAuthRepository();
    const catalogRepo = createMemoryCatalogRepository(RESTAURANTS, DISHES);
    const authService = createAuthService(authMem.repo);
    const { user } = await authService.signup({
      email: "suggest@example.com",
      password: "password123",
      name: "Suggest User",
      city: "Bengaluru",
      diet: "veg",
    });
    await authService.updateProfile(user.id, {
      allergens: ["peanut"],
      budgetPaise: 30000,
      lat: 12.9716,
      lng: 77.5946,
    });
    const searchService = createSearchService(
      catalogRepo,
      authService,
      () => clock
    );
    const fetchMock = vi.fn<typeof fetch>(async () => {
      if (!weatherResult) {
        throw new Error("weather unavailable");
      }
      return new Response(
        JSON.stringify({
          current: {
            temperature_2m: weatherResult.temperatureC,
            rain: weatherResult.rainMm,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    const weatherFetcher = createWeatherFetcher({
      fetchFn: fetchMock,
      nowFn: () => clock,
    });
    const contextService = createContextService({
      authService,
      searchService,
      weatherFetcher,
      nowFn: () => clock,
    });
    return { user, contextService };
  }

  it("never suggests unsafe, closed-restaurant, or over-budget dishes, and skips failed weather", async () => {
    const { user, contextService } = await setupAtClock(ist(13, 0), null);
    const res = await contextService.getSuggestions(user.id, { limit: 10 });

    expect(res.mealSlot).toBe("lunch");
    expect(res.weather).toBeNull();
    expect(res.hints).toEqual(["lunch"]);

    const ids = res.suggestions.map((s) => s.dish.id);
    expect(ids).not.toContain("d_unsafe_allergen");
    expect(ids).not.toContain("d_unsafe_diet");
    expect(ids).not.toContain("d_over_budget");
    expect(ids).not.toContain("d_closed_dish");
    expect(ids.length).toBeGreaterThan(0);
    for (const s of res.suggestions) {
      expect(s.dish.vegType).toBe("veg");
      expect(s.dish.allergens).not.toContain("peanut");
      expect(s.dish.pricePaise).toBeLessThanOrEqual(30000);
      expect(s.restaurant.isOpenNow).toBe(true);
    }
  });

  it("returns different top suggestions at lunch and late night", async () => {
    const lunch = await setupAtClock(ist(13, 0), {
      temperatureC: 26,
      rainMm: 0,
    });
    const lateNight = await setupAtClock(ist(23, 30), {
      temperatureC: 24,
      rainMm: 0,
    });

    const lunchRes = await lunch.contextService.getSuggestions(lunch.user.id, {
      limit: 1,
    });
    const nightRes = await lateNight.contextService.getSuggestions(
      lateNight.user.id,
      { limit: 1 }
    );

    expect(lunchRes.mealSlot).toBe("lunch");
    expect(nightRes.mealSlot).toBe("late night");
    expect(lunchRes.suggestions[0]?.dish.id).toBe("d_lunch_thali");
    expect(nightRes.suggestions[0]?.dish.id).toBe("d_late_burger");
  });

  it("treats weather hints as soft preferences (rain favors soup)", async () => {
    const rainy = await setupAtClock(ist(13, 0), {
      temperatureC: 17,
      rainMm: 3,
    });
    const res = await rainy.contextService.getSuggestions(rainy.user.id, {
      limit: 2,
    });
    expect(res.hints).toEqual(["lunch", "hot food", "soup"]);
    expect(res.suggestions[0]?.dish.id).toBe("d_soup");
  });
});
