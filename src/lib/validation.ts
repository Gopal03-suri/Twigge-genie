import { z } from "zod";
import { SUPPORTED_CITIES } from "./cities";

export const DIET_VALUES = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type DietValue = (typeof DIET_VALUES)[number];

export const KNOWN_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const dietSchema = z.enum(DIET_VALUES);

const allergenItemSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9_ -]+$/, "Allergen contains invalid characters");

export const allergensSchema = z
  .array(allergenItemSchema)
  .max(20)
  .transform((items) => [...new Set(items)].sort());

export const citySchema = z
  .string()
  .trim()
  .min(1, "City is required")
  .max(64)
  .refine(
    (value) =>
      SUPPORTED_CITIES.some((c) => c.toLowerCase() === value.toLowerCase()),
    {
      message: `City must be one of: ${SUPPORTED_CITIES.join(", ")}`,
    }
  )
  .transform((value) => {
    const match = SUPPORTED_CITIES.find(
      (c) => c.toLowerCase() === value.toLowerCase()
    );
    return match ?? value;
  });

export const emailSchema = z.email("Invalid email address").trim().toLowerCase();

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password is too long");

export const signupSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: z.string().trim().min(1, "Name is required").max(100),
  city: citySchema.optional(),
  diet: dietSchema.optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Password is required").max(128),
});

export const profileUpdateSchema = z
  .object({
    addressLabel: z.string().trim().max(240).nullable().optional(),
    lat: z.number().finite().min(-90).max(90).nullable().optional(),
    lng: z.number().finite().min(-180).max(180).nullable().optional(),
    city: citySchema.optional(),
    diet: dietSchema.optional(),
    allergens: allergensSchema.optional(),
    budgetPaise: z.number().int().min(0).max(100_000_000).nullable().optional(),
  })
  .refine(
    (val) => {
      const hasLat = val.lat !== undefined && val.lat !== null;
      const hasLng = val.lng !== undefined && val.lng !== null;
      const latNull = val.lat === null;
      const lngNull = val.lng === null;
      if (hasLat && !hasLng && val.lng !== undefined) return false;
      if (hasLng && !hasLat && val.lat !== undefined) return false;
      if (latNull && val.lng !== undefined && !lngNull) return false;
      if (lngNull && val.lat !== undefined && !latNull) return false;
      return true;
    },
    { message: "Provide both lat and lng together, or set both to null" }
  );

export const createTokenSchema = z.object({
  name: z.string().trim().min(1, "Token name is required").max(80),
  expiresInDays: z.number().int().min(1).max(365).optional(),
  scopes: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

export const tokenIdParamSchema = z.uuid("Invalid token id");

export const evalTokenSchema = z.object({
  diet: dietSchema,
  allergens: allergensSchema.default([]),
  city: citySchema,
  // Budget in rupees, matching intents.json; converted to integer paise in server logic.
  budget: z.number().finite().min(0).max(1_000_000).nullable().optional(),
});

export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 50;

export const restaurantIdParamSchema = z
  .string()
  .trim()
  .min(1, "Restaurant id is required")
  .max(40, "Restaurant id is too long")
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid restaurant id");

export const MAX_CART_ITEM_QUANTITY = 20;

export const dishIdParamSchema = z
  .string()
  .trim()
  .min(1, "Dish id is required")
  .max(40, "Dish id is too long")
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid dish id");

export const cartQuantitySchema = z
  .number()
  .int("Quantity must be an integer")
  .min(0, "Quantity cannot be negative")
  .max(
    MAX_CART_ITEM_QUANTITY,
    `Quantity cannot exceed ${MAX_CART_ITEM_QUANTITY}`
  );

export const setCartItemSchema = z.object({
  dishId: dishIdParamSchema,
  quantity: cartQuantitySchema,
});

export const setCartItemQuantitySchema = z.object({
  quantity: cartQuantitySchema,
});

export const orderPreviewSchema = z.object({
  deliveryAddress: z
    .string()
    .trim()
    .min(1, "Delivery address cannot be empty")
    .max(240, "Delivery address is too long")
    .optional(),
  max_total: z
    .number()
    .int("max_total must be an integer in paise")
    .min(0, "max_total cannot be negative")
    .max(100_000_000)
    .optional(),
  confirm_high_value: z.boolean().optional(),
});

export const placeOrderSchema = z.object({
  confirmationId: z.uuid("Invalid confirmation id"),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey cannot be empty")
    .max(120, "idempotencyKey is too long")
    .optional(),
});

export const orderIdParamSchema = z.uuid("Invalid order id");

export const searchDishesSchema = z
  .object({
    cuisine: z.string().trim().min(1, "Cuisine cannot be empty").max(60).optional(),
    veg: z.boolean().optional(),
    minPricePaise: z.number().int().min(0).max(100_000_000).optional(),
    maxPricePaise: z.number().int().min(0).max(100_000_000).optional(),
    minRating: z.number().finite().min(0).max(5).optional(),
    maxEtaMinutes: z.number().int().min(0).max(1440).optional(),
    minSpice: z.number().int().min(0).max(5).optional(),
    maxSpice: z.number().int().min(0).max(5).optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_SEARCH_LIMIT)
      .default(DEFAULT_SEARCH_LIMIT),
  })
  .refine(
    (val) =>
      val.minPricePaise === undefined ||
      val.maxPricePaise === undefined ||
      val.minPricePaise <= val.maxPricePaise,
    { message: "minPricePaise must be less than or equal to maxPricePaise" }
  )
  .refine(
    (val) =>
      val.minSpice === undefined ||
      val.maxSpice === undefined ||
      val.minSpice <= val.maxSpice,
    { message: "minSpice must be less than or equal to maxSpice" }
  );

export type SearchDishesInput = z.infer<typeof searchDishesSchema>;

const SEARCH_BOOLEAN_KEYS = new Set(["veg"]);
const SEARCH_NUMBER_KEYS = new Set([
  "minPricePaise",
  "maxPricePaise",
  "minRating",
  "maxEtaMinutes",
  "minSpice",
  "maxSpice",
  "limit",
]);
const SEARCH_STRING_KEYS = new Set(["cuisine"]);

/**
 * Converts URLSearchParams into a raw object suitable for `searchDishesSchema`.
 * Unknown keys (such as user_id, diet, allergens, city) are ignored so callers
 * can never override the authenticated user's profile.
 */
export function parseSearchQueryParams(
  searchParams: URLSearchParams
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const allowedKeys = [
    ...SEARCH_STRING_KEYS,
    ...SEARCH_BOOLEAN_KEYS,
    ...SEARCH_NUMBER_KEYS,
  ];
  for (const key of allowedKeys) {
    const values = searchParams.getAll(key);
    if (values.length === 0) continue;
    if (values.length > 1) {
      out[key] = values;
      continue;
    }
    const raw = values[0] ?? "";
    if (SEARCH_BOOLEAN_KEYS.has(key)) {
      if (raw === "true") out[key] = true;
      else if (raw === "false") out[key] = false;
      else out[key] = raw;
    } else if (SEARCH_NUMBER_KEYS.has(key)) {
      const trimmed = raw.trim();
      if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
        out[key] = Number(trimmed);
      } else {
        out[key] = raw;
      }
    } else {
      out[key] = raw;
    }
  }
  return out;
}

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}
