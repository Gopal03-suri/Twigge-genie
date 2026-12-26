import { NextResponse } from "next/server";
import {
  GROUP_ORDER_TTL_MS,
  GUEST_COOKIE_NAME,
  getGroupService,
} from "@/server/group";
import { errorToResponse, readJsonBody } from "@/server/http";

export const dynamic = "force-dynamic";

function readGuestToken(request: Request): string | null {
  const headerToken = request.headers.get("x-group-guest-token")?.trim();
  if (headerToken) return headerToken;
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === GUEST_COOKIE_NAME) {
      const val = v.join("=").trim();
      return val ? decodeURIComponent(val) : null;
    }
  }
  return null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params;
    const body = await readJsonBody(request);
    const existingGuestToken = readGuestToken(request);
    const { view, guestToken } = await getGroupService().addGuestItem(
      token,
      body,
      existingGuestToken
    );
    const res = NextResponse.json(view, { status: 201 });
    res.cookies.set(GUEST_COOKIE_NAME, guestToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: `/api/group/${encodeURIComponent(token)}`,
      maxAge: Math.floor(GROUP_ORDER_TTL_MS / 1000),
    });
    return res;
  } catch (err) {
    return errorToResponse(err);
  }
}
