import { fetchMeetings } from "../../../lib/jraCard";
import { respond } from "../../../lib/jraRoute";

export const dynamic = "force-dynamic";

// GET /api/jra/meetings → 出馬表が公開中の開催一覧
export async function GET() {
  return respond(async () => ({ meetings: await fetchMeetings() }));
}
