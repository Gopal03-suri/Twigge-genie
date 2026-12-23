import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { orderIdParamSchema } from "@/lib/validation";
import {
  orderViewOutputSchema,
  requireMcpUserId,
  toOrderToolOutput,
  type McpToolDependencies,
} from "../context";
import { mcpErrorResult, toMcpErrorResult } from "../errors";

export const cancelOrderInputSchema = z.object({
  orderId: orderIdParamSchema,
});

export function registerCancelOrderTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description:
        "Cancel an order owned by the authenticated user if it is still cancellable (PLACED or ACCEPTED).",
      inputSchema: cancelOrderInputSchema,
      outputSchema: orderViewOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const userId = requireMcpUserId(ctx);
      if (!userId) {
        return mcpErrorResult("UNAUTHORIZED", "Authentication required");
      }
      try {
        const order = await deps
          .getOrderService()
          .cancelOrder(userId, args.orderId);
        return {
          structuredContent: toOrderToolOutput(order),
        };
      } catch (err) {
        return toMcpErrorResult(err);
      }
    }
  );
}
