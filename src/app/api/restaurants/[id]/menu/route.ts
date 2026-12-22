import { NextResponse } from "next/server";
import { errorToResponse, requireAuth } from "@/server/http";
import { getSearchService } from "@/server/search";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;
    const menu = await getSearchService().getMenu(ctx.user.id, id);
    return NextResponse.json(menu);
  } catch (err) {
    return errorToResponse(err);
  }
}
