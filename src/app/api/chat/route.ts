import { getChatService } from "@/server/chat";
import { errorToResponse, readJsonBody, requireAuth } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function resolveMcpUrl(request: Request): string {
  const override = process.env.MCP_INTERNAL_URL?.trim();
  if (override) return override;
  return new URL("/mcp", request.url).toString();
}

export async function POST(request: Request): Promise<Response> {
  try {
    const ctx = await requireAuth(request);
    const body = await readJsonBody(request);
    return await getChatService().streamChat({
      userId: ctx.user.id,
      mcpUrl: resolveMcpUrl(request),
      rawBody: body,
      abortSignal: request.signal,
    });
  } catch (err) {
    return errorToResponse(err);
  }
}
