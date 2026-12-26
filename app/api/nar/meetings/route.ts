import * as source from "../../../lib/narCard";
import { cardHandlers } from "../../../lib/cardRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 地方競馬: GET /api/nar/meetings
export const GET = cardHandlers(source).meetings;
