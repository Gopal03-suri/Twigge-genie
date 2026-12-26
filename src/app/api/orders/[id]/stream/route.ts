import { errorToResponse, requireAuth } from "@/server/http";
import { createOrderStatusStreamResponse } from "@/server/order-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;
    return await createOrderStatusStreamResponse({
      userId: ctx.user.id,
      orderId: id,
      abortSignal: request.signal,
    });
  } catch (err) {
    return errorToResponse(err);
  }
}
