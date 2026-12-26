import { NextRequest } from "next/server";
import { fetchRaces } from "../../../lib/jraCard";
import { meetingParams, respond } from "../../../lib/jraRoute";

export const dynamic = "force-dynamic";

// GET /api/jra/races?date=YYYY-MM-DD&venue=中山 → その開催のレース一覧
export async function GET(req: NextRequest) {
  return respond(async () => {
    const { date, venue } = meetingParams(req);
    return { races: await fetchRaces(date, venue) };
  });
}
