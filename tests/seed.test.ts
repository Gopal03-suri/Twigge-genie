import { describe, expect, it } from "vitest";
import {
  mapDishRow,
  mapRestaurantRow,
  normalizeAllergens,
  parseOpenHours,
  rupeesToPaise,
} from "@/db/seed-utils";

describe("seed utilities", () => {
  it("parses daytime and overnight open_hours", () => {
    expect(parseOpenHours("10:00-23:00")).toEqual({
      openTimeMinutes: 600,
      closeTimeMinutes: 1380,
    });
    expect(parseOpenHours("18:00-02:00")).toEqual({
      openTimeMinutes: 1080,
      closeTimeMinutes: 120,
    });
    expect(parseOpenHours("invalid")).toEqual({
      openTimeMinutes: null,
      closeTimeMinutes: null,
    });
  });

  it("normalizes and deduplicates allergens", () => {
    expect(normalizeAllergens([" Gluten ", "tree_nut", "gluten", ""])).toEqual([
      "gluten",
      "tree_nut",
    ]);
  });

  it("converts rupees to integer paise", () => {
    expect(rupeesToPaise(343)).toBe(34300);
    expect(rupeesToPaise(199.99)).toBe(19999);
  });

  it("maps restaurant and dish rows cleanly", () => {
    const restaurant = mapRestaurantRow({
      id: "R001",
      name: "Chaat Hub 1",
      city: "Bengaluru",
      cuisine: "South Indian",
      description: "Fresh food.",
      lat: 13.04221,
      lng: 77.61355,
      rating: 4.7,
      open_hours: "18:00-02:00",
      is_open: true,
      price_band: 2,
    });
    expect(restaurant.id).toBe("R001");
    expect(restaurant.openTimeMinutes).toBe(1080);
    expect(restaurant.closeTimeMinutes).toBe(120);

    const dish = mapDishRow({
      id: "D0003",
      restaurant_id: "R001",
      name: "Rava Upma",
      veg_type: "veg",
      jain_friendly: true,
      spice_level: 1,
      allergens: ["Tree_Nut", "gluten"],
      price: 343,
      prep_minutes: 10,
      rating: 4.6,
    });
    expect(dish.id).toBe("D0003");
    expect(dish.pricePaise).toBe(34300);
    expect(dish.allergens).toEqual(["gluten", "tree_nut"]);
  });
});
