import { NextResponse } from "next/server";
import { getAuthService } from "@/server/auth";
import { errorToResponse, readJsonBody, requireAuth } from "@/server/http";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const profile = await getAuthService().getProfile(ctx.user.id);
    return NextResponse.json({ profile });
  } catch (err) {
    return errorToResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const body = await readJsonBody(request);
    const profile = await getAuthService().updateProfile(ctx.user.id, body);
    return NextResponse.json({ profile });
  } catch (err) {
    return errorToResponse(err);
  }
}

export async function PATCH(request: Request) {
  return PUT(request);
}
