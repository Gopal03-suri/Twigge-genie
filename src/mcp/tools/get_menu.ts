import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { restaurantIdParamSchema } from "@/lib/validation";
import {
  formatRupees,
  requireMcpUserId,
  vegTypeSchema,
  type McpToolDependencies,
} from "../context";
import { mcpErrorResult, toMcpErrorResult } from "../errors";

export const getMenuInputSchema = z.object({
  restaurantId: restaurantIdParamSchema,
});

export const getMenuOutputSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    rating: z.number(),
    openHours: z.string(),
    isOpenNow: z.boolean(),
    priceBand: z.number().int(),
  }),
  distanceKm: z.number().nullable(),
  travelMinutes: z.number().int().nullable(),
  dishes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      vegType: vegTypeSchema,
      jainFriendly: z.boolean(),
      spiceLevel: z.number().int(),
      allergens: z.array(z.string()),
      pricePaise: z.number().int(),
      priceRupees: z.string(),
      prepMinutes: z.number().int(),
      rating: z.number(),
      etaMinutes: z.number().int().nullable(),
    })
  ),
  checkedAt: z.string(),
  timezone: z.string(),
});

export function registerGetMenuTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "get_menu",
    {
      title: "Get Menu",
      description:
        "Fetch a restaurant's open status and safe dishes filtered for the authenticated user's diet and allergens. Prices are in paise and rupees.",
      inputSchema: getMenuInputSchema,
      outputSchema: getMenuOutputSchema,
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
        const res = await deps
          .getSearchService()
          .getMenu(userId, args.restaurantId);
        return {
          structuredContent: {
            restaurant: {
              id: res.restaurant.id,
              name: res.restaurant.name,
              city: res.restaurant.city,
              cuisine: res.restaurant.cuisine,
              rating: res.restaurant.rating,
              openHours: res.restaurant.openHours,
              isOpenNow: res.restaurant.isOpenNow,
              priceBand: res.restaurant.priceBand,
            },
            distanceKm: res.distanceKm,
            travelMinutes: res.travelMinutes,
            dishes: res.dishes.map((dish) => ({
              id: dish.id,
              name: dish.name,
              vegType: dish.vegType,
              jainFriendly: dish.jainFriendly,
              spiceLevel: dish.spiceLevel,
              allergens: dish.allergens,
              pricePaise: dish.pricePaise,
              priceRupees: formatRupees(dish.pricePaise),
              prepMinutes: dish.prepMinutes,
              rating: dish.rating,
              etaMinutes: dish.etaMinutes,
            })),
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
