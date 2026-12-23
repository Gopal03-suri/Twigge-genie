import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { cartQuantitySchema, dishIdParamSchema } from "@/lib/validation";
import {
  cartViewOutputSchema,
  requireMcpUserId,
  toCartToolOutput,
  type McpToolDependencies,
} from "../context";
import { mcpErrorResult, toMcpErrorResult } from "../errors";

export const addToCartInputSchema = z.object({
  dishId: dishIdParamSchema,
  quantity: cartQuantitySchema,
});

export function registerAddToCartTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "add_to_cart",
    {
      title: "Add To Cart",
      description:
        "Set the quantity of a dish in the authenticated user's cart (0 removes it). The server enforces dish safety, open hours, and single-restaurant cart rules.",
      inputSchema: addToCartInputSchema,
      outputSchema: cartViewOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const userId = requireMcpUserId(ctx);
      if (!userId) {
        return mcpErrorResult("UNAUTHORIZED", "Authentication required");
      }
      try {
        const cart = await deps.getCartService().setItemQuantity(userId, args);
        return {
          structuredContent: toCartToolOutput(cart),
        };
      } catch (err) {
        return toMcpErrorResult(err);
      }
    }
  );
}
