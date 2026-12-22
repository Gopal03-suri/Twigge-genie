import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { closeDb, getDb } from "../src/db";

if (!process.env.DATABASE_URL && fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}
import { dishes, restaurants } from "../src/db/schema";
import {
  mapDishRow,
  mapRestaurantRow,
  rawDishSchema,
  rawRestaurantSchema,
} from "../src/db/seed-utils";

const DATASET_DIR = path.resolve(
  process.cwd(),
  "data/1797832421911-twiggy_genie_v1 (1)/twiggy_genie_v1"
);

const BATCH_SIZE = 250;

function readJsonArray<T>(filePath: string, itemSchema: z.ZodType<T>): T[] {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  return z.array(itemSchema).parse(raw);
}

async function seed() {
  const restaurantInput = readJsonArray(
    path.join(DATASET_DIR, "restaurants.json"),
    rawRestaurantSchema
  );
  const dishInput = readJsonArray(
    path.join(DATASET_DIR, "dishes.json"),
    rawDishSchema
  );

  const restaurantRows = restaurantInput.map(mapRestaurantRow);
  const dishRows = dishInput.map(mapDishRow);

  const jainNonVeg = dishRows.filter(
    (d) => d.jainFriendly && d.vegType !== "veg"
  ).length;
  const eggWithoutAllergen = dishRows.filter(
    (d) => d.vegType === "egg" && !d.allergens.includes("egg")
  ).length;

  const db = getDb();

  await db.transaction(async (tx) => {
    for (let i = 0; i < restaurantRows.length; i += BATCH_SIZE) {
      const batch = restaurantRows.slice(i, i + BATCH_SIZE);
      await tx
        .insert(restaurants)
        .values(batch)
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            description: sql`excluded.description`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            openTimeMinutes: sql`excluded.open_time_minutes`,
            closeTimeMinutes: sql`excluded.close_time_minutes`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }

    for (let i = 0; i < dishRows.length; i += BATCH_SIZE) {
      const batch = dishRows.slice(i, i + BATCH_SIZE);
      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            pricePaise: sql`excluded.price_paise`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  console.log(
    JSON.stringify({
      seededRestaurants: restaurantRows.length,
      seededDishes: dishRows.length,
      warnings: { jainNonVeg, eggWithoutAllergen },
    })
  );
}

seed()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
