import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  getAuthService,
  type AuthContext,
  type AuthService,
} from "./auth";
import { AppError } from "./errors";

export function readCookieFromHeader(
  cookieHeader: string | null,
  name: string
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIndex + 1).trim());
    }
  }
  return null;
}

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
}

export async function requireAuth(
  request: Request,
  service: AuthService = getAuthService()
): Promise<AuthContext> {
  const ctx = await service.resolveAuth({
    authorizationHeader: request.headers.get("authorization"),
    sessionCookie: readCookieFromHeader(
      request.headers.get("cookie"),
      SESSION_COOKIE_NAME
    ),
  });
  if (!ctx) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return ctx;
}

export function errorToResponse(err: unknown): NextResponse {
  if (err instanceof AppError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  console.error("Unhandled route error:", err);
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message: "Internal server error" } },
    { status: 500 }
  );
}
