import { NextResponse } from "next/server";
import { getAuthService } from "@/server/auth";
import { errorToResponse, requireAuth } from "@/server/http";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;
    await getAuthService().revokeApiToken(ctx.user.id, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorToResponse(err);
  }
}
