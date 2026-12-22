import { NextResponse } from "next/server";
import { buildSessionCookie, getAuthService } from "@/server/auth";
import { errorToResponse, readJsonBody } from "@/server/http";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const { user, profile, session } = await getAuthService().signup(body);
    const res = NextResponse.json({ user, profile }, { status: 201 });
    res.cookies.set(buildSessionCookie(session.rawToken, session.expiresAt));
    return res;
  } catch (err) {
    return errorToResponse(err);
  }
}
