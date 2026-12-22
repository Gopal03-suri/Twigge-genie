import { NextResponse } from "next/server";
import { errorToResponse, readJsonBody, requireAuth } from "@/server/http";
import { getOrderService } from "@/server/order";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const orders = await getOrderService().listOrders(ctx.user.id);
    return NextResponse.json({ orders });
  } catch (err) {
    return errorToResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const body = await readJsonBody(request);
    const order = await getOrderService().placeOrder(ctx.user.id, body);
    return NextResponse.json({ order }, { status: 201 });
  } catch (err) {
    return errorToResponse(err);
  }
}
