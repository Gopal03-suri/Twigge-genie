import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { getAuthService, type AuthService } from "@/server/auth";

export function createTwiggyMcpHandler(
  authService: AuthService = getAuthService()
) {
  const mcpHandler = createMcpHandler(
    (server) => {
      // Temporary skeleton tool for Step 3; reads userId strictly from verified authInfo.
      server.registerTool(
        "whoami",
        {
          title: "Who Am I",
          description:
            "Return the authenticated user's diet preference and city.",
          inputSchema: z.object({}),
        },
        async (_args, ctx) => {
          const userId = ctx.http?.authInfo?.extra?.userId;
          if (typeof userId !== "string" || userId.length === 0) {
            return {
              isError: true,
              content: [{ type: "text", text: "Unauthorized" }],
            };
          }
          const result = await authService.whoami(userId);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(result),
              },
            ],
            structuredContent: result,
          };
        }
      );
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
    async (_req, bearerToken): Promise<AuthInfo | undefined> => {
      if (!bearerToken) return undefined;
      const ctx = await authService.authenticateBearerToken(bearerToken);
      if (!ctx) return undefined;
      return {
        token: bearerToken,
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
