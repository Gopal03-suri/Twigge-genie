import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { getAuthService, type AuthService } from "@/server/auth";
import {
  createMcpToolDependencies,
  type McpServiceOverrides,
} from "./context";
import { registerAddToCartTool } from "./tools/add_to_cart";
import { registerCancelOrderTool } from "./tools/cancel_order";
import { registerGetMenuTool } from "./tools/get_menu";
import { registerPlaceOrderTool } from "./tools/place_order";
import { registerPreviewOrderTool } from "./tools/preview_order";
import { registerSearchRestaurantsTool } from "./tools/search_restaurants";
import { registerTrackOrderTool } from "./tools/track_order";
import { registerViewCartTool } from "./tools/view_cart";

export function createTwiggyMcpHandler(
  authService: Pick<
    AuthService,
    "authenticateBearerToken"
  > = getAuthService(),
  serviceOverrides: McpServiceOverrides = {}
) {
  const deps = createMcpToolDependencies(authService, serviceOverrides);

  const mcpHandler = createMcpHandler(
    (server) => {
      registerSearchRestaurantsTool(server, deps);
      registerGetMenuTool(server, deps);
      registerAddToCartTool(server, deps);
      registerViewCartTool(server, deps);
      registerPreviewOrderTool(server, deps);
      registerPlaceOrderTool(server, deps);
      registerTrackOrderTool(server, deps);
      registerCancelOrderTool(server, deps);
    },
    {
      serverInfo: {
        name: "twiggy-genie",
        version: "0.1.0",
      },
      telemetry: false,
    }
  );

  return withMcpAuth(
    mcpHandler,
    async (req, bearerToken): Promise<AuthInfo | undefined> => {
      const authHeader = req.headers.get("authorization")?.trim() ?? "";
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
      if (!match || !match[1]) return undefined;
      const token = match[1];
      if (!bearerToken || bearerToken !== token) return undefined;
      const ctx = await deps.authService.authenticateBearerToken(token);
      if (!ctx) return undefined;
      return {
        token,
        clientId: ctx.user.id,
        scopes: [],
        expiresAt: ctx.tokenExpiresAt
          ? Math.floor(ctx.tokenExpiresAt.getTime() / 1000)
          : undefined,
        extra: {
          userId: ctx.user.id,
          tokenId: ctx.tokenId,
        },
      };
    },
    {
      required: true,
    }
  );
}

let defaultHandler: ((req: Request) => Promise<Response>) | undefined;

export function getTwiggyMcpHandler(): (req: Request) => Promise<Response> {
  if (!defaultHandler) {
    defaultHandler = createTwiggyMcpHandler();
  }
  return defaultHandler;
}
