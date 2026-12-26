import { fetchResult } from "../../../lib/narCard";
import { resultHandler } from "../../../lib/cardRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET /api/nar/result?date=YYYY-MM-DD&venue=競馬場&race=11  （確定前は result が null）
export const GET = resultHandler(fetchResult);
