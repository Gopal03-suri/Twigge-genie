import { NextResponse } from "next/server";
import { getAuthService } from "@/server/auth";
import { errorToResponse, readJsonBody, requireAuth } from "@/server/http";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const tokens = await getAuthService().listApiTokens(ctx.user.id);
    return NextResponse.json({ tokens });
  } catch (err) {
    return errorToResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const body = await readJsonBody(request);
    const created = await getAuthService().createApiToken(ctx.user.id, body);
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return errorToResponse(err);
  }
}
