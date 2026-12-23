import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { formatRupees, requireMcpUserId, type McpToolDependencies } from "../context";
import { mcpErrorResult, toMcpErrorResult } from "../errors";

export const previewOrderInputSchema = z.object({
  deliveryAddress: z.string().trim().min(1).max(240).optional(),
  max_total: z.number().int().min(0).max(100_000_000).optional(),
  confirm_high_value: z.boolean().optional(),
});

export const previewOrderOutputSchema = z.object({
  needs_confirmation: z.boolean(),
  confirmationId: z.string().nullable(),
  expiresAt: z.string().nullable(),
  cartVersion: z.number().int(),
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    cuisine: z.string(),
  }),
  items: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      unitPricePaise: z.number().int(),
      unitPriceRupees: z.string(),
      quantity: z.number().int(),
      lineTotalPaise: z.number().int(),
      lineTotalRupees: z.string(),
      prepMinutes: z.number().int(),
    })
  ),
  subtotalPaise: z.number().int(),
  subtotalRupees: z.string(),
  deliveryFeePaise: z.number().int(),
  deliveryFeeRupees: z.string(),
  taxPaise: z.number().int(),
  taxRupees: z.string(),
  totalPaise: z.number().int(),
  totalRupees: z.string(),
  deliveryAddress: z.string(),
  distanceKm: z.number(),
  travelMinutes: z.number().int(),
  prepMinutes: z.number().int(),
  etaMinutes: z.number().int(),
  effectiveBudgetPaise: z.number().int().nullable(),
  effectiveBudgetRupees: z.string().nullable(),
  highValueThresholdPaise: z.number().int(),
  highValueThresholdRupees: z.string(),
  checkedAt: z.string(),
  timezone: z.string(),
});

export function registerPreviewOrderTool(
  server: McpServer,
  deps: McpToolDependencies
) {
  server.registerTool(
    "preview_order",
    {
      title: "Preview Order",
      description:
        "Validate the cart, compute server-side pricing (paise and rupees) and ETA, and return a confirmationId valid for 5 minutes. For orders above 200000 paise (₹2000), returns needs_confirmation: true until re-run with confirm_high_value: true after explicit user approval. Always show the preview to the user before calling place_order.",
      inputSchema: previewOrderInputSchema,
      outputSchema: previewOrderOutputSchema,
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
        const preview = await deps
          .getPreviewService()
          .createPreview(userId, args);
        return {
          structuredContent: {
            needs_confirmation: preview.needs_confirmation,
            confirmationId: preview.confirmationId,
            expiresAt: preview.expiresAt,
            cartVersion: preview.cartVersion,
            restaurant: preview.restaurant,
            items: preview.items.map((item) => ({
              dishId: item.dishId,
              name: item.name,
              unitPricePaise: item.unitPricePaise,
              unitPriceRupees: formatRupees(item.unitPricePaise),
              quantity: item.quantity,
              lineTotalPaise: item.lineTotalPaise,
              lineTotalRupees: formatRupees(item.lineTotalPaise),
              prepMinutes: item.prepMinutes,
            })),
            subtotalPaise: preview.subtotalPaise,
            subtotalRupees: formatRupees(preview.subtotalPaise),
            deliveryFeePaise: preview.deliveryFeePaise,
            deliveryFeeRupees: formatRupees(preview.deliveryFeePaise),
            taxPaise: preview.taxPaise,
            taxRupees: formatRupees(preview.taxPaise),
            totalPaise: preview.totalPaise,
            totalRupees: formatRupees(preview.totalPaise),
            deliveryAddress: preview.deliveryAddress,
            distanceKm: preview.distanceKm,
            travelMinutes: preview.travelMinutes,
            prepMinutes: preview.prepMinutes,
            etaMinutes: preview.etaMinutes,
            effectiveBudgetPaise: preview.effectiveBudgetPaise,
            effectiveBudgetRupees:
              preview.effectiveBudgetPaise !== null
                ? formatRupees(preview.effectiveBudgetPaise)
                : null,
            highValueThresholdPaise: preview.highValueThresholdPaise,
            highValueThresholdRupees: formatRupees(
              preview.highValueThresholdPaise
            ),
            checkedAt: preview.checkedAt,
            timezone: preview.timezone,
          },
        };
      } catch (err) {
        return toMcpErrorResult(err);
      }
    }
  );
}
