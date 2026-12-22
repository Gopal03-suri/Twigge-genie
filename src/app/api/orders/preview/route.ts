import { NextResponse } from "next/server";
import { errorToResponse, readJsonBody, requireAuth } from "@/server/http";
import { getPreviewService } from "@/server/preview";

export async function POST(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const body = await readJsonBody(request);
    const preview = await getPreviewService().createPreview(ctx.user.id, body);
    return NextResponse.json(preview, { status: 200 });
  } catch (err) {
    return errorToResponse(err);
  }
}
