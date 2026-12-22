import { NextResponse } from "next/server";
import { evalTokenRateLimiter, getClientIp } from "@/lib/rate-limit";
import { getAuthService } from "@/server/auth";
import { errorToResponse, readJsonBody } from "@/server/http";

export async function POST(request: Request) {
  const clientIp = getClientIp(request.headers);
  const limit = evalTokenRateLimiter.check(clientIp);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Too many token requests. Please retry shortly.",
        },
      },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds) },
      }
    );
  }

  try {
    const body = await readJsonBody(request);
    const result = await getAuthService().issueEvalToken(body);
    return NextResponse.json({ token: result.token }, { status: 201 });
  } catch (err) {
    return errorToResponse(err);
  }
}
