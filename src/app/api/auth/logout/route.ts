import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  getAuthService,
} from "@/server/auth";
import { errorToResponse, readCookieFromHeader } from "@/server/http";

export async function POST(request: Request) {
  try {
    const token = readCookieFromHeader(
      request.headers.get("cookie"),
      SESSION_COOKIE_NAME
    );
    await getAuthService().logout(token);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(buildClearSessionCookie());
    return res;
  } catch (err) {
    return errorToResponse(err);
  }
}
