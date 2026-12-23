import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  orderViewOutputSchema,
  requireMcpUserId,
  toOrderToolOutput,
  type McpToolDependencies,
} from "../context";
import { mcpErrorResult, toMcpErrorResult } from "../errors";

export const placeOrderInputSchema = z.object({
  confirmationId: z.uuid("Invalid confirmation id"),
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
});

export function registerPlaceOrderTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description:
        "Place an order. ONLY call this tool after the user has clearly said yes to the preview returned by preview_order (items, total, address, and ETA). A valid confirmationId from preview_order is required.",
      inputSchema: placeOrderInputSchema,
      outputSchema: orderViewOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const userId = requireMcpUserId(ctx);
      if (!userId) {
        return mcpErrorResult("UNAUTHORIZED", "Authentication required");
      }
      try {
        const order = await deps.getOrderService().placeOrder(userId, args);
        return {
          structuredContent: toOrderToolOutput(order),
        };
      } catch (err) {
        return toMcpErrorResult(err);
      }
    }
  );
}
