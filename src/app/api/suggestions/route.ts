import { NextResponse } from "next/server";
import { getContextService } from "@/server/context";
import { errorToResponse, requireAuth } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const { searchParams } = new URL(request.url);
    const rawLimit = searchParams.get("limit");
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
    const limit =
      parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
        ? parsedLimit
        : undefined;

    const data = await getContextService().getSuggestions(ctx.user.id, { limit });
    return NextResponse.json(data);
  } catch (err) {
    return errorToResponse(err);
  }
}
