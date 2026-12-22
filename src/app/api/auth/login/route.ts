import { NextResponse } from "next/server";
import { buildSessionCookie, getAuthService } from "@/server/auth";
import { errorToResponse, readJsonBody } from "@/server/http";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const { user, session } = await getAuthService().login(body);
    const res = NextResponse.json({ user });
    res.cookies.set(buildSessionCookie(session.rawToken, session.expiresAt));
    return res;
  } catch (err) {
    return errorToResponse(err);
  }
}
