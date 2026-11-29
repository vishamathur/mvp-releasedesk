import { NextResponse } from "next/server";
import { listRemediation } from "@/lib/remediation-desk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  return NextResponse.json(listRemediation());
}
