import { NextRequest, NextResponse } from "next/server";
import { CardFetchError, FetchedResult, JRA_TRACKS, Meeting, NAR_TRACKS, RaceCard, RaceSummary } from "./cardTypes";

interface Source {
  fetchMeetings(): Promise<Meeting[]>;
  fetchMeetingsOn(date: string): Promise<Meeting[]>;
  fetchRaces(date: string, venue: string): Promise<RaceSummary[]>;
  fetchCard(date: string, venue: string, raceNumber: number): Promise<RaceCard>;
}

/** エラーを画面向けの文にして返す */
export async function respond(work: () => Promise<unknown>): Promise<NextResponse> {
  try {
    return NextResponse.json(await work(), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof CardFetchError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[出馬表取り込み]", e);
    return NextResponse.json({ error: "出馬表の取り込み中にエラーが発生しました。" }, { status: 500 });
  }
}

function meetingParams(req: NextRequest): { date: string; venue: string } {
  const date = req.nextUrl.searchParams.get("date") || "";
  const venue = req.nextUrl.searchParams.get("venue") || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || ![...JRA_TRACKS, ...NAR_TRACKS].includes(venue)) {
    throw new CardFetchError("開催日か競馬場の指定が正しくありません。", 400);
  }
  return { date, venue };
}

function raceParam(req: NextRequest): number {
  const race = Number(req.nextUrl.searchParams.get("race"));
  if (!Number.isInteger(race) || race < 1 || race > 12) throw new CardFetchError("レース番号の指定が正しくありません。", 400);
  return race;
}

/** 結果API */
export const resultHandler = (fetchResult: (date: string, venue: string, race: number) => Promise<FetchedResult | null>) =>
  (req: NextRequest) => respond(async () => {
    const { date, venue } = meetingParams(req);
    return { result: await fetchResult(date, venue, raceParam(req)) };
  });

/** 取り込みAPI（開催一覧・レース一覧・出馬表） */
export function cardHandlers(source: Source) {
  return {
    // date を付けるとその日の開催、付けなければ予想できる開催
    meetings: (req: NextRequest) => respond(async () => {
      const date = req.nextUrl.searchParams.get("date");
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new CardFetchError("開催日の指定が正しくありません。", 400);
      return { meetings: await (date ? source.fetchMeetingsOn(date) : source.fetchMeetings()) };
    }),
    races: (req: NextRequest) => respond(async () => {
      const { date, venue } = meetingParams(req);
      return { races: await source.fetchRaces(date, venue) };
    }),
    card: (req: NextRequest) => respond(async () => {
      const { date, venue } = meetingParams(req);
      return { card: await source.fetchCard(date, venue, raceParam(req)) };
    }),
  };
}
