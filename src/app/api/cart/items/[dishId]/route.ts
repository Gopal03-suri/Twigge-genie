import { NextResponse } from "next/server";
import { formatZodError, setCartItemQuantitySchema } from "@/lib/validation";
import { getCartService } from "@/server/cart";
import { AppError } from "@/server/errors";
import { errorToResponse, readJsonBody, requireAuth } from "@/server/http";

export async function PUT(
  request: Request,
  context: { params: Promise<{ dishId: string }> }
) {
  try {
    const ctx = await requireAuth(request);
    const { dishId } = await context.params;
    const body = await readJsonBody(request);
    const parsed = setCartItemQuantitySchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "INVALID_INPUT", formatZodError(parsed.error));
    }
    const cart = await getCartService().setItemQuantity(ctx.user.id, {
      dishId,
      quantity: parsed.data.quantity,
    });
    return NextResponse.json({ cart });
  } catch (err) {
    return errorToResponse(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ dishId: string }> }
) {
  try {
    const ctx = await requireAuth(request);
    const { dishId } = await context.params;
    const cart = await getCartService().setItemQuantity(ctx.user.id, {
      dishId,
      quantity: 0,
    });
    return NextResponse.json({ cart });
  } catch (err) {
    return errorToResponse(err);
  }
}
