import * as source from "../../../lib/narCard";
import { cardHandlers } from "../../../lib/cardRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 地方競馬: GET /api/nar/card?date=YYYY-MM-DD&venue=競馬場&race=11
export const GET = cardHandlers(source).card;
