import { NextResponse } from "next/server";
import { getCartService } from "@/server/cart";
import { errorToResponse, requireAuth } from "@/server/http";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const cart = await getCartService().getCart(ctx.user.id);
    return NextResponse.json({ cart });
  } catch (err) {
    return errorToResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const cart = await getCartService().clearCart(ctx.user.id);
    return NextResponse.json({ cart });
  } catch (err) {
    return errorToResponse(err);
  }
}
