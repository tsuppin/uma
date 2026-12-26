import { NextResponse } from "next/server";
import { checkNetkeiba } from "../../../lib/netkeibaCheck";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 確認版: GET /api/netkeiba/check → 1レースだけ取得できるかの結果
export async function GET() {
  return NextResponse.json(await checkNetkeiba(), { headers: { "Cache-Control": "no-store" } });
}
