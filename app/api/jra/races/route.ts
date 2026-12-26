import * as source from "../../../lib/jraCard";
import { cardHandlers } from "../../../lib/cardRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// JRA: GET /api/jra/races?date=YYYY-MM-DD&venue=競馬場
export const GET = cardHandlers(source).races;
