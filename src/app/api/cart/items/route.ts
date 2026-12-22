import { NextResponse } from "next/server";
import { getCartService } from "@/server/cart";
import { errorToResponse, readJsonBody, requireAuth } from "@/server/http";

export async function POST(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const body = await readJsonBody(request);
    const cart = await getCartService().setItemQuantity(ctx.user.id, body);
    return NextResponse.json({ cart });
  } catch (err) {
    return errorToResponse(err);
  }
}
