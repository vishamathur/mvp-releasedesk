import { NextResponse } from "next/server";
import { deliveryReportForDesk } from "@/lib/delivery-desk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ requestId: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { requestId } = await context.params;
  const result = await deliveryReportForDesk(requestId);
  return NextResponse.json(result, { status: result.ok ? 200 : result.disabled ? 403 : 404 });
}
