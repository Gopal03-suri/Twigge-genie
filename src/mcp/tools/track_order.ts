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

export const trackOrderInputSchema = z.object({
  orderId: orderIdParamSchema,
});

export function registerTrackOrderTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "track_order",
    {
      title: "Track Order",
      description:
        "Fetch the current status, timeline, items, and totals (in paise and rupees) for one of the authenticated user's orders.",
      inputSchema: trackOrderInputSchema,
      outputSchema: orderViewOutputSchema,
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
        const order = await deps
          .getOrderService()
          .trackOrder(userId, args.orderId);
        return {
          structuredContent: toOrderToolOutput(order),
        };
      } catch (err) {
        return toMcpErrorResult(err);
      }
    }
  );
}
