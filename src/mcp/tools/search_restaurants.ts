import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  formatRupees,
  requireMcpUserId,
  vegTypeSchema,
  type McpToolDependencies,
} from "../context";
import { mcpErrorResult, toMcpErrorResult } from "../errors";

const DEFAULT_MCP_SEARCH_LIMIT = 10;
const MAX_MCP_SEARCH_LIMIT = 20;

export const searchRestaurantsInputSchema = z.object({
  cuisine: z.string().trim().min(1).max(60).optional(),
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
    .max(MAX_MCP_SEARCH_LIMIT)
    .default(DEFAULT_MCP_SEARCH_LIMIT),
});

export const searchRestaurantsOutputSchema = z.object({
  results: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      vegType: vegTypeSchema,
      jainFriendly: z.boolean(),
      spiceLevel: z.number().int(),
      allergens: z.array(z.string()),
      pricePaise: z.number().int(),
      priceRupees: z.string(),
      prepMinutes: z.number().int(),
      rating: z.number(),
      restaurantId: z.string(),
      restaurantName: z.string(),
      cuisine: z.string(),
      restaurantRating: z.number(),
      openHours: z.string(),
      isOpenNow: z.boolean(),
      etaMinutes: z.number().int().nullable(),
      distanceKm: z.number().nullable(),
    })
  ),
  total: z.number().int(),
  limit: z.number().int(),
  truncated: z.boolean(),
  checkedAt: z.string(),
  timezone: z.string(),
});

export function registerSearchRestaurantsTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description:
        "Search currently open restaurants and safe dishes for the authenticated user's city, diet, and allergens. Returns a compact, limited list with prices in paise and rupees.",
      inputSchema: searchRestaurantsInputSchema,
      outputSchema: searchRestaurantsOutputSchema,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const userId = requireMcpUserId(ctx);
      if (!userId) {
        return mcpErrorResult("UNAUTHORIZED", "Authentication required");
      }
      try {
        const res = await deps.getSearchService().searchDishes(userId, args);
        return {
          structuredContent: {
            results: res.results.map((item) => ({
              dishId: item.dish.id,
              name: item.dish.name,
              vegType: item.dish.vegType,
              jainFriendly: item.dish.jainFriendly,
              spiceLevel: item.dish.spiceLevel,
              allergens: item.dish.allergens,
              pricePaise: item.dish.pricePaise,
              priceRupees: formatRupees(item.dish.pricePaise),
              prepMinutes: item.dish.prepMinutes,
              rating: item.dish.rating,
              restaurantId: item.restaurant.id,
              restaurantName: item.restaurant.name,
              cuisine: item.restaurant.cuisine,
              restaurantRating: item.restaurant.rating,
              openHours: item.restaurant.openHours,
              isOpenNow: item.restaurant.isOpenNow,
              etaMinutes: item.etaMinutes,
              distanceKm: item.distanceKm,
            })),
            total: res.total,
            limit: res.limit,
            truncated: res.truncated,
            checkedAt: res.checkedAt,
            timezone: res.timezone,
          },
        };
      } catch (err) {
        return toMcpErrorResult(err);
      }
    }
  );
}
