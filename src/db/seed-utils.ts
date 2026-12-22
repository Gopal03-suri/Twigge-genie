import { z } from "zod";

export const rawRestaurantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().finite(),
  lng: z.number().finite(),
  rating: z.number().finite(),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export const rawDishSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().finite().nonnegative(),
  prep_minutes: z.number().int().nonnegative(),
  rating: z.number().finite(),
});

export type RawRestaurant = z.infer<typeof rawRestaurantSchema>;
export type RawDish = z.infer<typeof rawDishSchema>;

export function parseOpenHours(openHours: string): {
  openTimeMinutes: number | null;
  closeTimeMinutes: number | null;
} {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours.trim());
  if (!match) {
    return { openTimeMinutes: null, closeTimeMinutes: null };
  }
  const oh = Number(match[1]);
  const om = Number(match[2]);
  const ch = Number(match[3]);
  const cm = Number(match[4]);
  if (oh > 23 || om > 59 || ch > 23 || cm > 59) {
    return { openTimeMinutes: null, closeTimeMinutes: null };
  }
  return {
    openTimeMinutes: oh * 60 + om,
    closeTimeMinutes: ch * 60 + cm,
  };
}

export function normalizeAllergens(allergens: string[]): string[] {
  const seen = new Set<string>();
  for (const item of allergens) {
    const normalized = item.trim().toLowerCase();
    if (normalized.length > 0) {
      seen.add(normalized);
    }
  }
  return [...seen].sort();
}

export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export function mapRestaurantRow(raw: RawRestaurant) {
  const { openTimeMinutes, closeTimeMinutes } = parseOpenHours(raw.open_hours);
  return {
    id: raw.id,
    name: raw.name,
    city: raw.city,
    cuisine: raw.cuisine,
    description: raw.description,
    lat: raw.lat,
    lng: raw.lng,
    rating: raw.rating,
    openHours: raw.open_hours,
    openTimeMinutes,
    closeTimeMinutes,
    isOpen: raw.is_open,
    priceBand: raw.price_band,
  };
}

export function mapDishRow(raw: RawDish) {
  return {
    id: raw.id,
    restaurantId: raw.restaurant_id,
    name: raw.name,
    vegType: raw.veg_type,
    jainFriendly: raw.jain_friendly,
    spiceLevel: raw.spice_level,
    allergens: normalizeAllergens(raw.allergens),
    pricePaise: rupeesToPaise(raw.price),
    prepMinutes: raw.prep_minutes,
    rating: raw.rating,
  };
}
