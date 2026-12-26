import * as source from "../../../lib/narCard";
import { cardHandlers } from "../../../lib/cardRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 地方競馬: GET /api/nar/races?date=YYYY-MM-DD&venue=競馬場
export const GET = cardHandlers(source).races;
