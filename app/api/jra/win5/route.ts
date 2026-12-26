import { fetchWin5Days } from "../../../lib/win5";
import { respond } from "../../../lib/cardRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// JRA: GET /api/jra/win5
export const GET = () => respond(async () => ({ days: await fetchWin5Days() }));
