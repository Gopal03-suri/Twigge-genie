import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DishRow, RestaurantRow } from "@/db/schema";
import { mapDishRow, rawDishSchema } from "@/db/seed-utils";
import { parseSearchQueryParams } from "@/lib/validation";
import { createAuthService } from "@/server/auth";
import {
  DEFAULT_DELIVERY_SPEED_KMH,
  estimateEtaBreakdown,
  estimateEtaMinutes,
  estimateTravelMinutes,
  haversineDistanceKm,
} from "@/server/eta";
import { getKolkataMinutesOfDay, isRestaurantOpen, isWithinOpenHours } from "@/server/opening";
import { evaluateDishSafety, isSafe } from "@/server/safety";
import { createSearchService } from "@/server/search";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";
import { createMemoryCatalogRepository } from "./helpers/memory-catalog-repo";

const mockedAuthService = vi.hoisted(() => ({
  resolveAuth: vi.fn(),
  getProfile: vi.fn(),
}));

const mockedSearchService = vi.hoisted(() => ({
  searchDishes: vi.fn(),
  getMenu: vi.fn(),
}));

vi.mock("@/server/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth")>();
  return {
    ...actual,
    getAuthService: () => mockedAuthService,
  };
});

vi.mock("@/server/search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/search")>();
  return {
    ...actual,
    getSearchService: () => mockedSearchService,
  };
});

function makeRestaurant(overrides: Partial<RestaurantRow> = {}): RestaurantRow {
  return {
    id: "R001",
    name: "Spice Courtyard",
    city: "Bengaluru",
    cuisine: "South Indian",
    description: "Freshly prepared South Indian food.",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.5,
    openHours: "10:00-23:00",
    openTimeMinutes: 10 * 60,
    closeTimeMinutes: 23 * 60,
    isOpen: true,
    priceBand: 2,
    ...overrides,
  };
}

function makeDish(overrides: Partial<DishRow> = {}): DishRow {
  return {
    id: "D0001",
    restaurantId: "R001",
    name: "Plain Dosa",
    vegType: "veg",
    jainFriendly: true,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 15000,
    prepMinutes: 10,
    rating: 4.4,
    ...overrides,
  };
}

describe("safety.isSafe", () => {
  it("enforces diet compatibility across veg, jain, eggetarian, and nonveg", () => {
    const jainVeg = makeDish({ vegType: "veg", jainFriendly: true });
    const regularVeg = makeDish({ vegType: "veg", jainFriendly: false });
    const eggDish = makeDish({ vegType: "egg", jainFriendly: false, allergens: ["egg"] });
    const eggDishWrongJain = makeDish({ vegType: "egg", jainFriendly: true, allergens: ["egg"] });
    const chickenDish = makeDish({ vegType: "nonveg", jainFriendly: false });
    const chickenDishWrongJain = makeDish({ vegType: "nonveg", jainFriendly: true });

    // jain
    expect(isSafe(jainVeg, { diet: "jain", allergens: [] })).toBe(true);
    expect(isSafe(regularVeg, { diet: "jain", allergens: [] })).toBe(false);
    expect(isSafe(eggDish, { diet: "jain", allergens: [] })).toBe(false);
    expect(isSafe(eggDishWrongJain, { diet: "jain", allergens: [] })).toBe(false);
    expect(isSafe(chickenDish, { diet: "jain", allergens: [] })).toBe(false);
    expect(isSafe(chickenDishWrongJain, { diet: "jain", allergens: [] })).toBe(false);

    // veg
    expect(isSafe(jainVeg, { diet: "veg", allergens: [] })).toBe(true);
    expect(isSafe(regularVeg, { diet: "veg", allergens: [] })).toBe(true);
    expect(isSafe(eggDish, { diet: "veg", allergens: [] })).toBe(false);
    expect(isSafe(chickenDish, { diet: "veg", allergens: [] })).toBe(false);

    // eggetarian
    expect(isSafe(jainVeg, { diet: "eggetarian", allergens: [] })).toBe(true);
    expect(isSafe(regularVeg, { diet: "eggetarian", allergens: [] })).toBe(true);
    expect(isSafe(eggDish, { diet: "eggetarian", allergens: [] })).toBe(true);
    expect(isSafe(chickenDish, { diet: "eggetarian", allergens: [] })).toBe(false);

    // nonveg
    expect(isSafe(jainVeg, { diet: "nonveg", allergens: [] })).toBe(true);
    expect(isSafe(regularVeg, { diet: "nonveg", allergens: [] })).toBe(true);
    expect(isSafe(eggDish, { diet: "nonveg", allergens: [] })).toBe(true);
    expect(isSafe(chickenDish, { diet: "nonveg", allergens: [] })).toBe(true);
  });

  it("blocks allergen conflicts with case/whitespace normalization and egg defense-in-depth", () => {
    const peanutDish = makeDish({ allergens: [" Peanut ", "soy"] });
    expect(isSafe(peanutDish, { diet: "nonveg", allergens: ["peanut"] })).toBe(false);
    expect(isSafe(peanutDish, { diet: "nonveg", allergens: ["SOY"] })).toBe(false);
    expect(isSafe(peanutDish, { diet: "nonveg", allergens: ["dairy"] })).toBe(true);

    // Egg dish missing "egg" in allergen array is still blocked when profile has "egg" allergy.
    const unlabeledEggDish = makeDish({ vegType: "egg", jainFriendly: false, allergens: [] });
    expect(isSafe(unlabeledEggDish, { diet: "eggetarian", allergens: ["egg"] })).toBe(false);
    expect(isSafe(unlabeledEggDish, { diet: "nonveg", allergens: ["egg"] })).toBe(false);
    expect(isSafe(unlabeledEggDish, { diet: "eggetarian", allergens: [] })).toBe(true);
  });

  it("treats all unknown, missing, or malformed data as unsafe", () => {
    const goodDish = makeDish();
    const goodProfile = { diet: "nonveg", allergens: [] };

    expect(evaluateDishSafety(null, goodProfile)).toEqual({
      safe: false,
      reason: "invalid_dish",
    });
    expect(evaluateDishSafety(goodDish, undefined)).toEqual({
      safe: false,
      reason: "invalid_profile",
    });
    expect(isSafe(goodDish, { diet: "vegan", allergens: [] })).toBe(false);
    expect(isSafe(goodDish, { diet: null, allergens: [] })).toBe(false);
    expect(isSafe({ ...goodDish, vegType: "unknown" }, goodProfile)).toBe(false);
    expect(isSafe({ ...goodDish, vegType: undefined }, goodProfile)).toBe(false);
    expect(isSafe({ ...goodDish, jainFriendly: null }, goodProfile)).toBe(false);
    expect(isSafe({ ...goodDish, jainFriendly: "true" }, { diet: "jain", allergens: [] })).toBe(false);
    expect(isSafe({ ...goodDish, allergens: null }, goodProfile)).toBe(false);
    expect(isSafe({ ...goodDish, allergens: "peanut" }, goodProfile)).toBe(false);
    expect(isSafe({ ...goodDish, allergens: [123] }, goodProfile)).toBe(false);
    expect(isSafe({ ...goodDish, allergens: [""] }, goodProfile)).toBe(false);
    expect(isSafe(goodDish, { diet: "nonveg", allergens: null })).toBe(false);
    expect(isSafe(goodDish, { diet: "nonveg", allergens: ["  "] })).toBe(false);
  });

  it("verifies zero unsafe dishes pass against the real dataset", () => {
    const dataPath = path.resolve(
      process.cwd(),
      "data/1797832421911-twiggy_genie_v1 (1)/twiggy_genie_v1/dishes.json"
    );
    const raw = JSON.parse(readFileSync(dataPath, "utf-8")) as unknown[];
    const dishes = raw.map((item) => mapDishRow(rawDishSchema.parse(item)));

    const jainPeanutFree = { diet: "jain", allergens: ["peanut", "dairy"] };
    const safeForJain = dishes.filter((d) => isSafe(d, jainPeanutFree));
    expect(safeForJain.length).toBeGreaterThan(0);
    for (const dish of safeForJain) {
      expect(dish.vegType).toBe("veg");
      expect(dish.jainFriendly).toBe(true);
      expect(dish.allergens).not.toContain("peanut");
      expect(dish.allergens).not.toContain("dairy");
    }

    const vegEggAllergic = { diet: "veg", allergens: ["egg", "shellfish"] };
    const safeForVeg = dishes.filter((d) => isSafe(d, vegEggAllergic));
    expect(safeForVeg.length).toBeGreaterThan(0);
    for (const dish of safeForVeg) {
      expect(dish.vegType).toBe("veg");
      expect(dish.allergens).not.toContain("egg");
      expect(dish.allergens).not.toContain("shellfish");
    }
  });
});

describe("eta", () => {
  it("calculates prep time + haversine travel time at documented speed", () => {
    expect(DEFAULT_DELIVERY_SPEED_KMH).toBe(25);
    const point = { lat: 12.9716, lng: 77.5946 };

    expect(haversineDistanceKm(point, point)).toBe(0);
    expect(estimateTravelMinutes(0)).toBe(0);
    expect(estimateEtaMinutes({ prepMinutes: 12, from: point, to: point })).toBe(12);

    // ~1 degree latitude is ~111.19 km.
    const dist = haversineDistanceKm({ lat: 12, lng: 77 }, { lat: 13, lng: 77 });
    expect(dist).toBeGreaterThan(110);
    expect(dist).toBeLessThan(112.5);

    // 5 km at 25 km/h = 12 minutes.
    expect(estimateTravelMinutes(5, 25)).toBe(12);
    // 5.1 km at 25 km/h = 12.24 min -> rounds up to 13 min.
    expect(estimateTravelMinutes(5.1, 25)).toBe(13);

    const breakdown = estimateEtaBreakdown({
      prepMinutes: 15,
      from: { lat: 12.9716, lng: 77.5946 },
      to: { lat: 13.04221, lng: 77.61355 },
    });
    expect(breakdown).not.toBeNull();
    expect(breakdown!.etaMinutes).toBe(breakdown!.prepMinutes + breakdown!.travelMinutes);
    expect(breakdown!.distanceKm).toBeGreaterThan(7);
    expect(breakdown!.distanceKm).toBeLessThan(9);
  });

  it("returns null on invalid or missing coordinates and prep time", () => {
    const valid = { lat: 12.97, lng: 77.59 };
    expect(estimateEtaMinutes({ prepMinutes: 10, from: valid, to: { lat: null, lng: null } })).toBeNull();
    expect(estimateEtaMinutes({ prepMinutes: 10, from: { lat: 99, lng: 77 }, to: valid })).toBeNull();
    expect(estimateEtaMinutes({ prepMinutes: 10, from: { lat: Number.NaN, lng: 77 }, to: valid })).toBeNull();
    expect(estimateEtaMinutes({ prepMinutes: -1, from: valid, to: valid })).toBeNull();
    expect(() => estimateTravelMinutes(-1)).toThrow(RangeError);
    expect(() => estimateTravelMinutes(1, 0)).toThrow(RangeError);
  });
});

describe("opening checks in Asia/Kolkata", () => {
  it("handles daytime schedules using Asia/Kolkata regardless of host timezone", () => {
    const r = { isOpen: true, openTimeMinutes: 10 * 60, closeTimeMinutes: 23 * 60 };

    // 04:29 UTC = 09:59 IST (closed)
    expect(getKolkataMinutesOfDay(new Date("2026-12-22T04:29:00Z"))).toBe(9 * 60 + 59);
    expect(isRestaurantOpen(r, new Date("2026-12-22T04:29:00Z"))).toBe(false);

    // 04:30 UTC = 10:00 IST (open)
    expect(isRestaurantOpen(r, new Date("2026-12-22T04:30:00Z"))).toBe(true);

    // 17:29 UTC = 22:59 IST (open)
    expect(isRestaurantOpen(r, new Date("2026-12-22T17:29:00Z"))).toBe(true);

    // 17:30 UTC = 23:00 IST (closed)
    expect(isRestaurantOpen(r, new Date("2026-12-22T17:30:00Z"))).toBe(false);
  });

  it("handles overnight schedules (18:00-02:00 IST)", () => {
    const r = { isOpen: true, openTimeMinutes: 18 * 60, closeTimeMinutes: 2 * 60 };

    // 12:29 UTC = 17:59 IST (closed)
    expect(isRestaurantOpen(r, new Date("2026-12-22T12:29:00Z"))).toBe(false);
    // 12:30 UTC = 18:00 IST (open)
    expect(isRestaurantOpen(r, new Date("2026-12-22T12:30:00Z"))).toBe(true);
    // 19:00 UTC = 00:30 IST next day (open)
    expect(isRestaurantOpen(r, new Date("2026-12-22T19:00:00Z"))).toBe(true);
    // 20:29 UTC = 01:59 IST next day (open)
    expect(isRestaurantOpen(r, new Date("2026-12-22T20:29:00Z"))).toBe(true);
    // 20:30 UTC = 02:00 IST next day (closed)
    expect(isRestaurantOpen(r, new Date("2026-12-22T20:30:00Z"))).toBe(false);
  });

  it("fails closed when isOpen is false or hours/clock are invalid", () => {
    const midday = new Date("2026-12-22T07:00:00Z"); // 12:30 IST
    expect(isRestaurantOpen({ isOpen: false, openTimeMinutes: 600, closeTimeMinutes: 1380 }, midday)).toBe(false);
    expect(isRestaurantOpen({ isOpen: true, openTimeMinutes: null, closeTimeMinutes: 1380 }, midday)).toBe(false);
    expect(isRestaurantOpen({ isOpen: true, openTimeMinutes: 600, closeTimeMinutes: null }, midday)).toBe(false);
    expect(isRestaurantOpen({ isOpen: true, openTimeMinutes: 600, closeTimeMinutes: 600 }, midday)).toBe(false);
    expect(isWithinOpenHours(600, 1380, new Date("invalid"))).toBe(false);
  });
});

describe("searchService", () => {
  const restaurants: RestaurantRow[] = [
    makeRestaurant({
      id: "R001",
      name: "South Spice",
      city: "Bengaluru",
      cuisine: "South Indian",
      lat: 12.9716,
      lng: 77.5946,
      openHours: "10:00-23:00",
      openTimeMinutes: 600,
      closeTimeMinutes: 1380,
      isOpen: true,
    }),
    makeRestaurant({
      id: "R002",
      name: "North Flavors",
      city: "Bengaluru",
      cuisine: "North Indian",
      lat: 13.06,
      lng: 77.65,
      openHours: "10:00-23:00",
      openTimeMinutes: 600,
      closeTimeMinutes: 1380,
      isOpen: true,
    }),
    makeRestaurant({
      id: "R003",
      name: "Closed Kitchen",
      city: "Bengaluru",
      cuisine: "South Indian",
      isOpen: false,
    }),
    makeRestaurant({
      id: "R004",
      name: "Late Night Hub",
      city: "Bengaluru",
      cuisine: "Chinese",
      openHours: "18:00-02:00",
      openTimeMinutes: 1080,
      closeTimeMinutes: 120,
      isOpen: true,
    }),
    makeRestaurant({
      id: "R005",
      name: "Mumbai Kitchen",
      city: "Mumbai",
      cuisine: "South Indian",
      isOpen: true,
    }),
  ];

  const dishes: DishRow[] = [
    makeDish({
      id: "D0001",
      restaurantId: "R001",
      name: "Jain Plain Dosa",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 1,
      allergens: [],
      pricePaise: 12000,
      prepMinutes: 10,
      rating: 4.8,
    }),
    makeDish({
      id: "D0002",
      restaurantId: "R001",
      name: "Peanut Chutney Dosa",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 2,
      allergens: ["peanut"],
      pricePaise: 14000,
      prepMinutes: 8,
      rating: 4.9,
    }),
    makeDish({
      id: "D0003",
      restaurantId: "R001",
      name: "Masala Dosa",
      vegType: "veg",
      jainFriendly: false,
      spiceLevel: 3,
      allergens: ["dairy"],
      pricePaise: 18000,
      prepMinutes: 12,
      rating: 4.2,
    }),
    makeDish({
      id: "D0004",
      restaurantId: "R001",
      name: "Egg Dosa",
      vegType: "egg",
      jainFriendly: false,
      spiceLevel: 3,
      allergens: ["egg"],
      pricePaise: 20000,
      prepMinutes: 12,
      rating: 4.6,
    }),
    makeDish({
      id: "D0005",
      restaurantId: "R001",
      name: "Chicken Dosa",
      vegType: "nonveg",
      jainFriendly: false,
      spiceLevel: 5,
      allergens: [],
      pricePaise: 26000,
      prepMinutes: 15,
      rating: 4.7,
    }),
    // Corrupted/unknown dish row must never appear
    {
      ...makeDish({ id: "D0006", restaurantId: "R001", name: "Mystery Dish" }),
      allergens: null as unknown as string[],
    },
    makeDish({
      id: "D0007",
      restaurantId: "R002",
      name: "Paneer Tikka",
      vegType: "veg",
      jainFriendly: false,
      spiceLevel: 4,
      allergens: ["dairy"],
      pricePaise: 32000,
      prepMinutes: 20,
      rating: 4.5,
    }),
    makeDish({
      id: "D0008",
      restaurantId: "R003",
      name: "Closed Dosa",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 1,
      allergens: [],
      pricePaise: 10000,
      prepMinutes: 5,
      rating: 5.0,
    }),
    makeDish({
      id: "D0009",
      restaurantId: "R004",
      name: "Veg Hakka Noodles",
      vegType: "veg",
      jainFriendly: false,
      spiceLevel: 2,
      allergens: ["gluten", "soy"],
      pricePaise: 21000,
      prepMinutes: 12,
      rating: 4.3,
    }),
    makeDish({
      id: "D0010",
      restaurantId: "R005",
      name: "Mumbai Idli",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 1,
      allergens: [],
      pricePaise: 9000,
      prepMinutes: 5,
      rating: 4.9,
    }),
  ];

  async function setup(options: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens?: string[];
    city?: string;
    lat?: number | null;
    lng?: number | null;
    clockIso?: string;
  }) {
    const { repo } = createMemoryAuthRepository();
    const auth = createAuthService(repo);
    const { user } = await auth.signup({
      email: "user@example.com",
      password: "password123",
      name: "Test User",
      city: options.city ?? "Bengaluru",
      diet: options.diet,
    });
    await auth.updateProfile(user.id, {
      allergens: options.allergens ?? [],
      lat: options.lat === undefined ? 12.9716 : options.lat,
      lng: options.lng === undefined ? 77.5946 : options.lng,
    });
    const catalog = createMemoryCatalogRepository(restaurants, dishes);
    const clock = new Date(options.clockIso ?? "2026-12-22T07:00:00Z"); // 12:30 IST
    const search = createSearchService(catalog, auth, () => clock);
    return { user, auth, search };
  }

  it("never returns unsafe, unknown, closed, or other-city dishes in search or menu", async () => {
    const { user, search } = await setup({
      diet: "jain",
      allergens: ["peanut"],
    });

    // Even if caller tries to spoof diet/allergens/city/user_id, profile safety still wins.
    const res = await search.searchDishes(user.id, {
      veg: false,
      diet: "nonveg",
      allergens: [],
      city: "Mumbai",
      user_id: "spoofed",
    });

    expect(res.results.map((r) => r.dish.id)).toEqual(["D0001"]);
    expect(res.total).toBe(1);
    expect(res.truncated).toBe(false);
    expect(res.timezone).toBe("Asia/Kolkata");

    const menu = await search.getMenu(user.id, "R001");
    expect(menu.restaurant.id).toBe("R001");
    expect(menu.restaurant.isOpenNow).toBe(true);
    expect(menu.dishes.map((d) => d.id)).toEqual(["D0001"]);
  });

  it("filters accurately by cuisine, veg, price, rating, maxEtaMinutes, spice, and limit", async () => {
    const { user, search } = await setup({ diet: "nonveg" });

    // veg=true narrows nonveg user to veg dishes only (D0006 corrupted stays excluded).
    const vegOnly = await search.searchDishes(user.id, { veg: true });
    expect(vegOnly.results.every((r) => r.dish.vegType === "veg")).toBe(true);
    expect(vegOnly.results.map((r) => r.dish.id)).not.toContain("D0004");
    expect(vegOnly.results.map((r) => r.dish.id)).not.toContain("D0005");
    expect(vegOnly.results.map((r) => r.dish.id)).not.toContain("D0006");

    // cuisine case-insensitive
    const north = await search.searchDishes(user.id, { cuisine: "north indian" });
    expect(north.results.map((r) => r.dish.id)).toEqual(["D0007"]);

    // price range (paise)
    const price = await search.searchDishes(user.id, {
      minPricePaise: 15000,
      maxPricePaise: 25000,
    });
    expect(price.results.map((r) => r.dish.id).sort()).toEqual(["D0003", "D0004"]);

    // rating
    const rated = await search.searchDishes(user.id, { minRating: 4.7 });
    expect(rated.results.map((r) => r.dish.id).sort()).toEqual(["D0001", "D0002", "D0005"]);

    // spice range
    const mild = await search.searchDishes(user.id, { maxSpice: 2 });
    expect(mild.results.map((r) => r.dish.id).sort()).toEqual(["D0001", "D0002"]);

    const spicy = await search.searchDishes(user.id, { minSpice: 4 });
    expect(spicy.results.map((r) => r.dish.id).sort()).toEqual(["D0005", "D0007"]);

    // maxEtaMinutes excludes far R002 (> 25 min travel) and keeps close R001
    const fast = await search.searchDishes(user.id, { maxEtaMinutes: 12 });
    expect(fast.results.map((r) => r.dish.id).sort()).toEqual(["D0001", "D0002", "D0003", "D0004"]);
    expect(fast.results.every((r) => r.etaMinutes !== null && r.etaMinutes <= 12)).toBe(true);

    // limit + truncated
    const limited = await search.searchDishes(user.id, { limit: 2 });
    expect(limited.results).toHaveLength(2);
    expect(limited.limit).toBe(2);
    expect(limited.total).toBeGreaterThan(2);
    expect(limited.truncated).toBe(true);
  });

  it("includes overnight restaurants only during IST overnight hours", async () => {
    // 19:00 UTC = 00:30 IST (only R004 18:00-02:00 is open)
    const { user, search } = await setup({
      diet: "veg",
      clockIso: "2026-12-22T19:00:00Z",
    });
    const res = await search.searchDishes(user.id, {});
    expect(res.results.map((r) => r.dish.id)).toEqual(["D0009"]);
  });

  it("rejects maxEtaMinutes when user has no coordinates and handles missing menu restaurant", async () => {
    const { user, search } = await setup({ diet: "nonveg", lat: null, lng: null });
    await expect(
      search.searchDishes(user.id, { maxEtaMinutes: 20 })
    ).rejects.toMatchObject({ status: 400, code: "LOCATION_REQUIRED" });

    // Without maxEtaMinutes, search succeeds with null ETA.
    const res = await search.searchDishes(user.id, {});
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results[0]!.etaMinutes).toBeNull();

    await expect(search.getMenu(user.id, "R999")).rejects.toMatchObject({
      status: 404,
      code: "RESTAURANT_NOT_FOUND",
    });
    await expect(search.getMenu(user.id, "bad id!")).rejects.toMatchObject({
      status: 400,
      code: "INVALID_INPUT",
    });
  });

  it("validates query bounds in searchDishes", async () => {
    const { user, search } = await setup({ diet: "nonveg" });
    await expect(
      search.searchDishes(user.id, { minPricePaise: 50000, maxPricePaise: 10000 })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
    await expect(
      search.searchDishes(user.id, { minSpice: 4, maxSpice: 1 })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
    await expect(
      search.searchDishes(user.id, { limit: 51 })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
  });
});

describe("parseSearchQueryParams", () => {
  it("strips identity/safety overrides and preserves invalid values for Zod rejection", () => {
    const params = new URLSearchParams(
      "cuisine=South+Indian&veg=true&maxPricePaise=25000&minRating=4.2&maxEtaMinutes=30&maxSpice=2&limit=5&user_id=evil&diet=nonveg&allergens=none"
    );
    expect(parseSearchQueryParams(params)).toEqual({
      cuisine: "South Indian",
      veg: true,
      maxPricePaise: 25000,
      minRating: 4.2,
      maxEtaMinutes: 30,
      maxSpice: 2,
      limit: 5,
    });

    const bad = new URLSearchParams("veg=yes&maxPricePaise=abc&limit=1&limit=2");
    expect(parseSearchQueryParams(bad)).toEqual({
      veg: "yes",
      maxPricePaise: "abc",
      limit: ["1", "2"],
    });
  });
});

describe("REST routes", () => {
  beforeEach(() => {
    mockedAuthService.resolveAuth.mockReset();
    mockedAuthService.getProfile.mockReset();
    mockedSearchService.searchDishes.mockReset();
    mockedSearchService.getMenu.mockReset();
  });

  it("GET /api/search requires auth and passes sanitized query params with session userId", async () => {
    const { GET } = await import("@/app/api/search/route");

    mockedAuthService.resolveAuth.mockResolvedValueOnce(null);
    const unauth = await GET(new Request("http://localhost/api/search"));
    expect(unauth.status).toBe(401);

    mockedAuthService.resolveAuth.mockResolvedValueOnce({
      user: { id: "user-123", email: "u@example.com", name: "U", createdAt: new Date() },
      authMethod: "token",
    });
    mockedSearchService.searchDishes.mockResolvedValueOnce({
      results: [],
      total: 0,
      limit: 10,
      truncated: false,
      checkedAt: "2026-12-22T07:00:00.000Z",
      timezone: "Asia/Kolkata",
    });

    const res = await GET(
      new Request(
        "http://localhost/api/search?cuisine=South+Indian&veg=true&maxPricePaise=20000&limit=10&user_id=attacker&diet=nonveg"
      )
    );
    expect(res.status).toBe(200);
    expect(mockedSearchService.searchDishes).toHaveBeenCalledWith("user-123", {
      cuisine: "South Indian",
      veg: true,
      maxPricePaise: 20000,
      limit: 10,
    });
  });

  it("GET /api/restaurants/[id]/menu requires auth and delegates to searchService.getMenu", async () => {
    const { GET } = await import("@/app/api/restaurants/[id]/menu/route");

    mockedAuthService.resolveAuth.mockResolvedValueOnce(null);
    const unauth = await GET(
      new Request("http://localhost/api/restaurants/R001/menu"),
      { params: Promise.resolve({ id: "R001" }) }
    );
    expect(unauth.status).toBe(401);

    mockedAuthService.resolveAuth.mockResolvedValueOnce({
      user: { id: "user-123", email: "u@example.com", name: "U", createdAt: new Date() },
      authMethod: "token",
    });
    mockedSearchService.getMenu.mockResolvedValueOnce({
      restaurant: { id: "R001" },
      distanceKm: 1.2,
      travelMinutes: 3,
      dishes: [],
      checkedAt: "2026-12-22T07:00:00.000Z",
      timezone: "Asia/Kolkata",
    });

    const res = await GET(
      new Request("http://localhost/api/restaurants/R001/menu"),
      { params: Promise.resolve({ id: "R001" }) }
    );
    expect(res.status).toBe(200);
    expect(mockedSearchService.getMenu).toHaveBeenCalledWith("user-123", "R001");
  });
});
