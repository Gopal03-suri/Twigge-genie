import { NextResponse } from "next/server";
import { getGroupService } from "@/server/group";
import { errorToResponse, requireAuth } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const group = await getGroupService().getHostGroupOrder(ctx.user.id);
    return NextResponse.json({ group });
  } catch (err) {
    return errorToResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireAuth(request);
    const result = await getGroupService().startGroupOrder(ctx.user.id);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return errorToResponse(err);
  }
}
