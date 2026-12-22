import { NextResponse } from "next/server";
import { errorToResponse, requireAuth } from "@/server/http";
import { getOrderService } from "@/server/order";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;
    const order = await getOrderService().cancelOrder(ctx.user.id, id);
    return NextResponse.json({ order });
  } catch (err) {
    return errorToResponse(err);
  }
}
