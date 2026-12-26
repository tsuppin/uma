import * as source from "../../../lib/jraCard";
import { cardHandlers } from "../../../lib/cardRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// JRA: GET /api/jra/meetings[?date=YYYY-MM-DD]
export const GET = cardHandlers(source).meetings;
