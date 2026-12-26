import { NextResponse } from "next/server";
import { GUEST_COOKIE_NAME, getGroupService } from "@/server/group";
import { errorToResponse } from "@/server/http";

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

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params;
    const guestToken = readGuestToken(request);
    const view = await getGroupService().getGuestView(token, guestToken);
    return NextResponse.json(view);
  } catch (err) {
    return errorToResponse(err);
  }
}
