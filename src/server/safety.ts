import type { DietType, VegType } from "@/db/schema";

const VALID_DIETS: ReadonlySet<string> = new Set<DietType>([
  "veg",
  "jain",
  "eggetarian",
  "nonveg",
]);

const VALID_VEG_TYPES: ReadonlySet<string> = new Set<VegType>([
  "veg",
  "egg",
  "nonveg",
]);

export interface DishSafetyInput {
  vegType: unknown;
  jainFriendly: unknown;
  allergens: unknown;
}

export interface ProfileSafetyInput {
  diet: unknown;
  allergens: unknown;
}

export type SafetyFailureReason =
  | "invalid_dish"
  | "invalid_profile"
  | "unknown_diet"
  | "unknown_veg_type"
  | "unknown_jain_flag"
  | "unknown_dish_allergens"
  | "unknown_profile_allergens"
  | "diet_mismatch"
  | "allergen_conflict";

export type SafetyCheckResult =
  | { safe: true }
  | { safe: false; reason: SafetyFailureReason };

function normalizeAllergensStrict(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const normalized: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return null;
    }
    const cleaned = item.trim().toLowerCase();
    if (cleaned.length === 0) {
      return null;
    }
    normalized.push(cleaned);
  }
  return normalized;
}

/**
 * Evaluates whether a dish is safe for a user profile.
 * Fails closed: any missing, malformed, or unrecognized diet, vegType,
 * jainFriendly flag, or allergen data is treated as unsafe.
 */
export function evaluateDishSafety(
  dish: DishSafetyInput | null | undefined,
  profile: ProfileSafetyInput | null | undefined
): SafetyCheckResult {
  if (!dish || typeof dish !== "object") {
    return { safe: false, reason: "invalid_dish" };
  }
  if (!profile || typeof profile !== "object") {
    return { safe: false, reason: "invalid_profile" };
  }

  if (typeof profile.diet !== "string" || !VALID_DIETS.has(profile.diet)) {
    return { safe: false, reason: "unknown_diet" };
  }
  const diet = profile.diet as DietType;

  if (typeof dish.vegType !== "string" || !VALID_VEG_TYPES.has(dish.vegType)) {
    return { safe: false, reason: "unknown_veg_type" };
  }
  const vegType = dish.vegType as VegType;

  if (typeof dish.jainFriendly !== "boolean") {
    return { safe: false, reason: "unknown_jain_flag" };
  }

  const dishAllergens = normalizeAllergensStrict(dish.allergens);
  if (dishAllergens === null) {
    return { safe: false, reason: "unknown_dish_allergens" };
  }

  const profileAllergens = normalizeAllergensStrict(profile.allergens);
  if (profileAllergens === null) {
    return { safe: false, reason: "unknown_profile_allergens" };
  }

  if (diet === "jain" && (vegType !== "veg" || dish.jainFriendly !== true)) {
    return { safe: false, reason: "diet_mismatch" };
  }
  if (diet === "veg" && vegType !== "veg") {
    return { safe: false, reason: "diet_mismatch" };
  }
  if (diet === "eggetarian" && vegType !== "veg" && vegType !== "egg") {
    return { safe: false, reason: "diet_mismatch" };
  }

  const blockedAllergens = new Set(profileAllergens);
  if (blockedAllergens.has("egg") && vegType === "egg") {
    return { safe: false, reason: "allergen_conflict" };
  }
  for (const allergen of dishAllergens) {
    if (blockedAllergens.has(allergen)) {
      return { safe: false, reason: "allergen_conflict" };
    }
  }

  return { safe: true };
}

/**
 * Returns true only when the dish is verified safe for the user's diet and allergens.
 * Unknown or invalid data always returns false.
 */
export function isSafe(
  dish: DishSafetyInput | null | undefined,
  profile: ProfileSafetyInput | null | undefined
): boolean {
  return evaluateDishSafety(dish, profile).safe;
}
