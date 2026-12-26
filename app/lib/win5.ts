// ==========================================
// WIN5の対象レースを調べる（サーバー側専用）
//
// 出馬表の一覧（netkeiba）に付いているWIN5の印から対象の5レースを決める。
// 印がちょうど5つ読めない日だけ、JRA公式の「WIN5対象レース」の表で補う。
// どちらでも5レースに決まらないときは、推測で埋めずに理由を返す。
// ==========================================

import * as cheerio from "cheerio";
import iconv from "iconv-lite";
import { CardFetchError, JRA_TRACKS, Win5Day } from "./cardTypes";
import { fetchMeetings, getList, Listed, reuse } from "./jraCard";

const OFFICIAL = "https://www.jra.go.jp/kouza/win5/info/racelist.html";

/** 公式の表 → 開催日ごとの対象レース。年は書かれていないので月日（"12-27"）をキーにする */
export function parseOfficial(html: string): Map<string, { venue: string; raceNumber: number }[]> {
  const $ = cheerio.load(html);
  const out = new Map<string, { venue: string; raceNumber: number }[]>();
  $("tr").each((_, el) => {
    const text = $(el).text().normalize("NFKC").replace(/\s+/g, "");
    const day = text.match(/^(\d{1,2})月(\d{1,2})日/);
    if (!day) return;
    const races = [...text.matchAll(new RegExp(`(${JRA_TRACKS.join("|")})(\\d{1,2})(?:R|レース)`, "g"))]
      .map(m => ({ venue: m[1], raceNumber: Number(m[2]) }));
    if (races.length === 5) out.set(`${day[1].padStart(2, "0")}-${day[2].padStart(2, "0")}`, races);
  });
  return out;
}

const officialCache = reuse<ReturnType<typeof parseOfficial>>(60 * 60 * 1000);
const getOfficial = () => officialCache("table", async () => {
  let res: Response;
  try {
    res = await fetch(OFFICIAL, {
      headers: { "User-Agent": "keiba_app/1.0 (personal use)", "Accept-Language": "ja" },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new CardFetchError("WIN5の対象レースを確認できませんでした（JRA公式に接続できません）。");
  }
  if (!res.ok) throw new CardFetchError(`WIN5の対象レースを確認できませんでした（JRA公式 HTTP ${res.status}）。`);
  const raw = Buffer.from(await res.arrayBuffer());
  const utf8 = raw.toString("utf8");
  return parseOfficial(utf8.includes("\uFFFD") ? iconv.decode(raw, "shift_jis") : utf8);
});

const byStart = (a: Listed, b: Listed) => a.startTime.localeCompare(b.startTime);

async function win5On(date: string): Promise<Win5Day> {
  const list = await getList(date);
  let races = list.filter(r => r.win5).sort(byStart);
  if (races.length !== 5) {
    try {
      const official = (await getOfficial()).get(date.slice(5)) ?? [];
      races = official.flatMap(o => list.find(r => r.venue === o.venue && r.raceNumber === o.raceNumber) ?? []);
    } catch (e) {
      if (e instanceof CardFetchError) return { date, races: [], error: e.message };
      throw e;
    }
  }
  if (races.length !== 5) return { date, races: [], error: "この日のWIN5対象レースは見つかりませんでした。" };
  return { date, races: races.map(({ venue, raceNumber, name, startTime }) => ({ venue, raceNumber, name, startTime })) };
}

/** 公開中の開催日ごとのWIN5対象レース */
export async function fetchWin5Days(): Promise<Win5Day[]> {
  const dates = [...new Set((await fetchMeetings()).map(m => m.date))];
  const days: Win5Day[] = [];
  for (const date of dates) days.push(await win5On(date));
  return days;
}
