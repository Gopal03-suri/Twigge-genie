import { NextResponse } from "next/server";
import { parseSearchQueryParams } from "@/lib/validation";
import { errorToResponse, requireAuth } from "@/server/http";
import { getSearchService } from "@/server/search";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const { searchParams } = new URL(request.url);
    const rawQuery = parseSearchQueryParams(searchParams);
    const data = await getSearchService().searchDishes(ctx.user.id, rawQuery);
    return NextResponse.json(data);
  } catch (err) {
    return errorToResponse(err);
  }
}
