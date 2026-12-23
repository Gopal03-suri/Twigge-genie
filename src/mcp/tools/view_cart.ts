import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  cartViewOutputSchema,
  requireMcpUserId,
  toCartToolOutput,
  type McpToolDependencies,
} from "../context";
import { mcpErrorResult, toMcpErrorResult } from "../errors";

export const viewCartInputSchema = z.object({});

export function registerViewCartTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "view_cart",
    {
      title: "View Cart",
      description:
        "View the authenticated user's current cart, totals in paise and rupees, ETA, and any warnings.",
      inputSchema: viewCartInputSchema,
      outputSchema: cartViewOutputSchema,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async (_args, ctx) => {
      const userId = requireMcpUserId(ctx);
      if (!userId) {
        return mcpErrorResult("UNAUTHORIZED", "Authentication required");
      }
      try {
        const cart = await deps.getCartService().getCart(userId);
        return {
          structuredContent: toCartToolOutput(cart),
        };
      } catch (err) {
        return toMcpErrorResult(err);
      }
    }
  );
}
