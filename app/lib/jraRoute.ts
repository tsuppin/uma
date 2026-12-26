import { NextRequest, NextResponse } from "next/server";
import { JRA_VENUES, JraFetchError } from "./jraCard";

/** JRA取り込みAPI共通: 入力を確認し、エラーを画面向けの文にして返す */
export async function respond(work: () => Promise<unknown>): Promise<NextResponse> {
  try {
    return NextResponse.json(await work(), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof JraFetchError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[JRA取り込み]", e);
    return NextResponse.json({ error: "出馬表の取り込み中にエラーが発生しました。" }, { status: 500 });
  }
}

export function meetingParams(req: NextRequest): { date: string; venue: string } {
  const date = req.nextUrl.searchParams.get("date") || "";
  const venue = req.nextUrl.searchParams.get("venue") || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Object.values(JRA_VENUES).includes(venue)) {
    throw new JraFetchError("開催日か競馬場の指定が正しくありません。", 400);
  }
  return { date, venue };
}
