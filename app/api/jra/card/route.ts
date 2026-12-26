import { NextRequest } from "next/server";
import { fetchCard, JraFetchError } from "../../../lib/jraCard";
import { meetingParams, respond } from "../../../lib/jraRoute";

export const dynamic = "force-dynamic";

// GET /api/jra/card?date=YYYY-MM-DD&venue=中山&race=11 → 出馬表
export async function GET(req: NextRequest) {
  return respond(async () => {
    const { date, venue } = meetingParams(req);
    const race = Number(req.nextUrl.searchParams.get("race"));
    if (!Number.isInteger(race) || race < 1 || race > 12) throw new JraFetchError("レース番号の指定が正しくありません。", 400);
    return { card: await fetchCard(date, venue, race) };
  });
}
