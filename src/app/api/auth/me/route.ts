import { NextResponse } from "next/server";
import { getAuthService } from "@/server/auth";
import { errorToResponse, requireAuth } from "@/server/http";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const profile = await getAuthService().getProfile(ctx.user.id);
    return NextResponse.json({
      user: ctx.user,
      profile,
      authMethod: ctx.authMethod,
    });
  } catch (err) {
    return errorToResponse(err);
  }
}
