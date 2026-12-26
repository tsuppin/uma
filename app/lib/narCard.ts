// ==========================================
// 地方競馬の出馬表を、地方競馬情報サイト公式の「データダウンロード」から取り込む（サーバー側専用）
//
// 公式説明書: https://www.keiba.go.jp/pdf/manual/data_pdf_manual.pdf
//   - プログラムでの取得が認められているのはこの機能だけ。他の画面は読みに行かないこと
//   - 取得の上限: 当日ファイルは2分に1回、月次ファイルは1日1回
// そのため取得結果は Next.js のキャッシュ（Vercelでは全サーバー共有）に置いて使い回す。
// 取得したデータの転載は禁止されているので、リポジトリには保存しない。
// ==========================================

import { gunzipSync, gzipSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { unstable_cache } from "next/cache";
import { Horse, PastRace, Race } from "../types";
import { CardFetchError, FetchedResult, Meeting, NAR_TRACKS, RaceCard, RaceSummary, todayJst } from "./cardTypes";
import { estimateStyle } from "./parser";
import { checkedLaps } from "./resultUtils";

const BASE = "https://www.keiba.go.jp/KeibaWeb/DataDownload";
const DAILY_MS = 2 * 60 * 1000;
const HISTORY_MONTHS = 4; // 今月と過去3か月から前走以前を組み立てる
const MAX_PAST = 5;

type Row = Record<string, string>;

// ---------- CSV ----------

/** 引用符つき（コーナー通過順などカンマを含む値）に対応したCSV読み取り */
export function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [], value = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (src[i + 1] === '"') { value += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(value); value = ""; }
    else if (c === "\n") { row.push(value); rows.push(row); row = []; value = ""; }
    else if (c !== "\r") value += c;
  }
  if (value || row.length) { row.push(value); rows.push(row); }
  const [head, ...body] = rows;
  if (!head) return [];
  return body.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

function readTables(zip: Uint8Array, suffixes: string[]): Record<string, Row[]> {
  const files = unzipSync(zip, { filter: f => suffixes.some(s => f.name.toLowerCase().endsWith(`${s}.csv`)) });
  const out: Record<string, Row[]> = Object.fromEntries(suffixes.map(s => [s, []]));
  for (const [name, data] of Object.entries(files)) {
    const suffix = suffixes.find(s => name.toLowerCase().endsWith(`${s}.csv`));
    if (suffix) out[suffix].push(...parseCsv(strFromU8(data)));
  }
  return out;
}

// ---------- 取得 ----------

async function download(kind: "Race" | "Odds", query: string): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/${kind}DataDownload?${query}`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; keiba_app; personal use)" },
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new CardFetchError("地方競馬情報サイトに接続できませんでした。しばらくしてからお試しください。");
  }
  if (!res.ok) throw new CardFetchError(`地方競馬情報サイトから取得できませんでした（HTTP ${res.status}）。`, res.status === 404 ? 404 : 502);
  const data = new Uint8Array(await res.arrayBuffer());
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw new CardFetchError("地方競馬情報サイトがデータを返しませんでした（メンテナンス中の可能性があります）。");
  return data;
}

const pack = (v: unknown) => gzipSync(JSON.stringify(v)).toString("base64");
const unpack = <T>(s: string) => JSON.parse(gunzipSync(Buffer.from(s, "base64")).toString("utf8")) as T;

interface Daily { at: number; racelist: Row[]; horselist: Row[]; payback: Row[]; odds: Row[] }

/** 当日ファイル。まだ発売前などでオッズだけ取れないときは、オッズなしで続ける */
async function downloadDaily(): Promise<string> {
  const at = Date.now();
  const [race, odds] = await Promise.all([
    download("Race", "type=daily").then(z => readTables(z, ["racelist", "horselist", "payback"])),
    download("Odds", "type=daily").then(z => readTables(z, ["odds"]).odds.filter(r => r["賭式"] === "単勝"))
      .catch(e => { console.warn("[地方オッズ]", e instanceof Error ? e.message : e); return [] as Row[]; }),
  ]);
  return pack({ at, racelist: race.racelist, horselist: race.horselist, payback: race.payback, odds } satisfies Daily);
}

let daily: Daily | null = null;
let dailyPending: Promise<Daily> | null = null;
let dailyFailure: { at: number; error: unknown } | null = null;

async function getDaily(): Promise<Daily> {
  if (daily && Date.now() - daily.at < DAILY_MS) return daily;
  // 失敗直後の連打で公式サイトに負荷をかけない
  if (dailyFailure && Date.now() - dailyFailure.at < 30 * 1000) throw dailyFailure.error;
  dailyPending ??= (async () => {
    try {
      const slot = String(Math.floor(Date.now() / DAILY_MS));
      const packed = await unstable_cache(downloadDaily, ["nar-daily2", slot], { revalidate: 600 })();
      daily = unpack<Daily>(packed);
      dailyFailure = null;
      return daily;
    } catch (error) {
      dailyFailure = { at: Date.now(), error };
      throw error;
    } finally { dailyPending = null; }
  })();
  return dailyPending;
}

// ---------- 過去走 ----------

type PastByHorse = Record<string, PastRace[]>;

const num = (s: string | undefined) => { const n = Number((s ?? "").replace(/,/g, "")); return s && Number.isFinite(n) ? n : 0; };
const jockeyName = (s: string | undefined) => (s ?? "").replace(/^[▲△☆◇★]/, "").trim(); // 減量記号を除く
const isoDate = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
const raceKey = (r: Row) => `${r["競馬場"]}|${r["競走年月日"]}|${num(r["レース番号"])}`;

function toCondition(s: string | undefined): Race["condition"] | undefined {
  if (!s) return undefined;
  if (s.startsWith("稍")) return "稍重";
  if (s.startsWith("不")) return "不良";
  return s === "良" || s === "重" ? s : undefined;
}

const toSurface = (s: string | undefined): Race["surface"] => (s?.includes("障") ? "障害" : s?.includes("芝") ? "芝" : "ダート");

/** "1250" / "1:25.0" → 85.0秒 */
export function toSeconds(s: string | undefined): number {
  if (!s) return 0;
  const m = s.match(/^(?:(\d+):)?(\d{1,2})\.(\d)$/) || s.match(/^(\d)??(\d{2})(\d)$/);
  return m ? Number(m[1] || 0) * 60 + Number(m[2]) + Number(m[3]) / 10 : 0;
}

function formatTime(sec: number): string {
  if (!sec) return "";
  const t = Math.round(sec * 10), m = Math.floor(t / 600), rest = ((t % 600) / 10).toFixed(1);
  return m ? `${m}:${rest.padStart(4, "0")}` : rest;
}

/** コーナー通過順 "(1,10),9,6-(3,4)" から馬番ごとの位置を求める。括弧内は横並びなので同じ順位 */
export function cornerPositions(order: string): Map<number, number> {
  const pos = new Map<number, number>();
  let place = 1;
  for (const m of order.normalize("NFKC").matchAll(/\(([^)]*)\)|(\d+)/g)) {
    const group = (m[1] ?? m[2]).split(/\D+/).filter(Boolean).map(Number);
    for (const n of group) if (!pos.has(n)) pos.set(n, place);
    place += group.length;
  }
  return pos;
}

export function buildPastRaces(racelist: Row[], horselist: Row[]): PastByHorse {
  const races = new Map(racelist.map(r => [raceKey(r), r]));
  const runners = new Map<string, Row[]>();
  for (const h of horselist) {
    if (!/^\d+$/.test(h["着順"] || "")) continue; // 未確定・取消・中止
    const key = raceKey(h);
    if (runners.has(key)) runners.get(key)!.push(h); else runners.set(key, [h]);
  }

  const out: PastByHorse = {};
  for (const [key, list] of runners) {
    const race = races.get(key);
    if (!race || !NAR_TRACKS.includes(race["競馬場"])) continue;
    const corners = Array.from({ length: 8 }, (_, i) => race[`コーナー通過順${i + 1}`]).filter(Boolean).map(cornerPositions);
    const ranked = [...list].sort((a, b) => num(a["着順"]) - num(b["着順"]));
    const winner = ranked[0], second = ranked[1];
    const best = toSeconds(winner["タイム"]);
    for (const h of list) {
      const time = toSeconds(h["タイム"]);
      const won = num(h["着順"]) === 1;
      const rivalTime = won ? toSeconds(second?.["タイム"]) : best;
      const passing = corners.map(c => c.get(num(h["馬番"]))).filter((p): p is number => !!p);
      (out[h["馬名"]] ??= []).push({
        date: isoDate(race["競走年月日"]),
        venue: race["競馬場"],
        raceName: race["レース名"] || race["競走種類名称"] || "",
        raceClass: race["レース名"] || race["競走種類名称"] || "",
        distance: num(race["距離"]),
        direction: (["右", "左"] as const).find(d => race["回り"]?.startsWith(d)) || "",
        surface: toSurface(race["芝ダート区分"]),
        condition: toCondition(race["馬場"]) || "良",
        result: num(h["着順"]),
        headCount: num(race["頭数"]) || list.length,
        popularity: num(h["人気"]) || undefined,
        jockey: jockeyName(h["騎手名"]),
        jockeyWeight: num(h["負担重量"]) || undefined,
        time: formatTime(time),
        weight: num(h["馬体重"]),
        passingPositions: passing.join("-"),
        corner4Position: passing.length ? passing[passing.length - 1] : undefined,
        last3fTime: h["上がり3F"] || "",
        winnerName: (won ? second : winner)?.["馬名"] || "",
        timeDiff: time && rivalTime ? Math.round(Math.abs(time - rivalTime) * 10) / 10 : undefined,
        odds: 0,
        prize: 0,
      });
    }
  }
  return out;
}

// ---------- 結果 ----------

const PAYBACK_COLUMNS = 54;

/** 払戻金の行（同着のレースは複数行）を券種ごとにまとめる。列の並びは公式説明書のとおり */
export function buildRefunds(rows: Row[]): FetchedResult["refunds"] {
  const out = {
    win: [], place: [], bracketQuinella: [], quinella: [], exacta: [], wide: [], trio: [], trifecta: [],
  } as Required<FetchedResult["refunds"]>;
  for (const row of rows) {
    const heads = Object.keys(row).map(h => h.normalize("NFKC")), v = Object.values(row);
    if (heads.length !== PAYBACK_COLUMNS || !heads[4].startsWith("単勝") || !heads[24].startsWith("馬複") || !heads[44].startsWith("3連複") || !heads[49].startsWith("3連単")) {
      throw new CardFetchError("地方競馬の払戻金データの形式が変わったため、結果を読み取れませんでした。");
    }
    // at: 組番の開始位置、size: 頭数。そのあとに払戻金・人気が続く
    const read = <T>(list: T[], at: number, size: number, name: string, mark: string) => {
      const numbers = v.slice(at, at + size).map(num), payout = num(v[at + size]);
      const combo = numbers.join(mark);
      if (payout <= 0 || numbers.some(n => n <= 0) || list.some(x => (x as Record<string, unknown>)[name] === combo)) return;
      list.push({ [name]: combo, payout, popularity: num(v[at + size + 1]) } as T);
    };
    read(out.win, 4, 1, "horse", "");
    for (const at of [7, 10, 13]) read(out.place, at, 1, "horse", "");
    read(out.bracketQuinella, 16, 2, "bracket", "-");
    read(out.quinella, 24, 2, "combination", "-");
    read(out.exacta, 28, 2, "combination", "→");
    for (const at of [32, 36, 40]) read(out.wide, at, 2, "combination", "-");
    read(out.trio, 44, 3, "combination", "-");
    read(out.trifecta, 49, 3, "combination", "→");
  }
  return out;
}

/** 着順と払戻金の両方が出ていなければ null */
export function buildResult(race: Row, entries: Row[], payback: Row[]): FetchedResult | null {
  const finished = entries.filter(h => /^\d+$/.test(h["着順"] || "")).sort((a, b) => num(a["着順"]) - num(b["着順"]) || num(a["馬番"]) - num(b["馬番"]));
  const refunds = buildRefunds(payback);
  if (num(finished[0]?.["着順"]) !== 1 || !refunds.win?.length) return null;
  const orders = Array.from({ length: 8 }, (_, i) => ({ name: race[`コーナー名称${i + 1}`] || "", order: race[`コーナー通過順${i + 1}`] })).filter(c => c.order);
  const corners = orders.map(c => cornerPositions(c.order));
  const winTime = formatTime(toSeconds(finished[0]["タイム"]));
  const laps = Array.from({ length: 15 }, (_, i) => race[`ハロンタイム${i + 1}`]).filter(Boolean).map(s => toSeconds(s).toFixed(1));
  return {
    result: finished.map(h => ({
      rank: num(h["着順"]), horseNumber: num(h["馬番"]), horseName: h["馬名"],
      time: formatTime(toSeconds(h["タイム"])), margin: h["着差"] || undefined,
      odds: 0, popularity: num(h["人気"]) || undefined,
      jockey: jockeyName(h["騎手名"]), jockeyWeight: num(h["負担重量"]) || undefined, trainer: h["調教師"],
      belonging: h["調教師所属"] || undefined, last3f: h["上がり3F"] || undefined,
      passing: corners.map(c => c.get(num(h["馬番"]))).filter(Boolean).join("-") || undefined,
      weight: num(h["馬体重"]) || undefined, weightChange: num((h["馬体重増減"] || "").normalize("NFKC").replace(/[+±]/g, "")),
      prize: num(race[`${h["着順"]}着賞金(円)`] || race[`${h["着順"]}着賞金（円）`]) / 10000,
    })),
    refunds,
    cornerPassings: orders.length ? orders.map((c, i) => `${c.name || `${i + 1}つ目`}: ${c.order}`) : undefined,
    ...checkedLaps(laps, winTime),
  };
}

const RESULT_DAYS = 14; // 月次ファイルから残す結果の日数（容量を抑えるため）

interface Month { past: PastByHorse; results: Record<string, FetchedResult> }

/** 月次ファイルは1日1回しか取れないので、過去走と結果を1回の取得で両方作る */
export function buildMonth(racelist: Row[], horselist: Row[], payback: Row[]): Month {
  const byKey = (rows: Row[]) => {
    const map = new Map<string, Row[]>();
    for (const r of rows) { const k = raceKey(r); if (map.has(k)) map.get(k)!.push(r); else map.set(k, [r]); }
    return map;
  };
  const horses = byKey(horselist), paid = byKey(payback);
  const days = [...new Set(payback.map(r => r["競走年月日"]))].sort().slice(-RESULT_DAYS);
  const results: Month["results"] = {};
  for (const race of racelist) {
    const key = raceKey(race);
    if (!days.includes(race["競走年月日"]) || !NAR_TRACKS.includes(race["競馬場"])) continue;
    try {
      const r = buildResult(race, horses.get(key) ?? [], paid.get(key) ?? []);
      if (r) results[key] = r;
    } catch (e) { console.warn("[地方の結果]", key, e instanceof Error ? e.message : e); } // 過去走は使えるので続ける
  }
  return { past: buildPastRaces(racelist, horselist), results };
}

async function downloadMonth(year: number, month: number): Promise<string> {
  const t = readTables(await download("Race", `type=monthly&k_year=${year}&k_month=${month}`), ["racelist", "horselist", "payback"]);
  return pack(buildMonth(t.racelist, t.horselist, t.payback));
}

const months = new Map<string, Promise<Month>>();

function getMonth(year: number, month: number, isCurrent: boolean): Promise<Month> {
  // 今月分は毎日午前2時ごろ更新されるので、3時を区切りに1日1回。過ぎた月は月1回だけ取り直す
  const stamp = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, isCurrent ? 10 : 7);
  const key = `${year}-${month}@${stamp}`;
  let job = months.get(key);
  if (!job) {
    for (const k of months.keys()) if (k.startsWith(`${year}-${month}@`)) months.delete(k);
    job = unstable_cache(() => downloadMonth(year, month), ["nar-month2", key], { revalidate: (isCurrent ? 1 : 31) * 86400 })()
      .then(s => unpack<Month>(s));
    job.catch(() => months.delete(key));
    months.set(key, job);
  }
  return job;
}

async function getPastRaces(date: string): Promise<{ find: (horse: string) => PastRace[]; complete: boolean }> {
  const [y, m] = date.split("-").map(Number);
  const results = await Promise.allSettled(Array.from({ length: HISTORY_MONTHS }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return getMonth(d.getUTCFullYear(), d.getUTCMonth() + 1, i === 0);
  }));
  const loaded = results.flatMap(r => (r.status === "fulfilled" ? [r.value.past] : []));
  return {
    complete: loaded.length === HISTORY_MONTHS,
    find: horse => loaded.flatMap(p => p[horse] || []).filter(p => p.date < date)
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_PAST),
  };
}

// ---------- 出馬表 ----------

const toStart = (s: string | undefined) => (s && /^\d{3,4}$/.test(s) ? s.padStart(4, "0").replace(/^(\d{2})/, "$1:") : "");

function toRecord(s: string | undefined): [number, number, number, number] | undefined {
  const m = s?.replace(/\s/g, "").match(/^(\d+)-(\d+)-(\d+)-(\d+)$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : undefined;
}

export function buildCard(race: Row, entries: Row[], odds: Row[], past: (horse: string) => PastRace[]): RaceCard {
  const win = new Map(odds.map(o => [num(o["番号1"]), o]));
  const horses: Horse[] = [];
  const scratched: string[] = [];
  let weightReady = true;
  for (const h of entries) {
    const name = h["馬名"], number = num(h["馬番"]);
    if (!name) continue;
    if (/取消|除外|取止/.test(`${h["着順"]}${h["着差"]}${h["タイム"]}`)) { scratched.push(name); continue; }
    if (!number) throw new CardFetchError("枠順がまだ確定していません。確定後にもう一度お試しください。", 409);
    const pastRaces = past(name);
    const weight = num(h["馬体重"]);
    if (!weight) weightReady = false;
    const o = win.get(number);
    const best = h["最高タイム"] ? formatTime(toSeconds(h["最高タイム"])) : "";
    horses.push({
      id: `nar-${number}`,
      number, frame: num(h["枠番"]), name,
      belonging: h["調教師所属"] || undefined,
      gender: h["性"] === "牡" || h["性"] === "牝" ? h["性"] : "セン",
      age: num(h["齢"]),
      coatColor: h["毛色"] || "",
      weight: weight || pastRaces[0]?.weight || 480,
      weightChange: weight ? num(h["馬体重増減"].normalize("NFKC").replace(/[+±]/g, "")) : 0,
      jockey: jockeyName(h["騎手名"]),
      jockeyWeight: num(h["負担重量"]),
      trainer: h["調教師"] || "",
      stableLocation: h["調教師所属"] || undefined,
      owner: h["馬主氏名"] || "",
      breeder: h["生産牧場名"] || "",
      birthday: h["生年月日"] || undefined,
      sire: h["父馬名"] || "", dam: h["母馬名"] || "", bms: h["母父馬名"] || "",
      bloodline: h["父馬名"] || "",
      style: estimateStyle(pastRaces),
      odds: num(o?.["オッズ"]) || undefined,
      popularity: num(o?.["人気"]) || undefined,
      totalResults: toRecord(h["全成績"]),
      venueResults: toRecord(h["当競馬場成績"]),
      courseResults: toRecord(h["うち当距離成績"]),
      bestTimes: best ? { [String(num(race["距離"]))]: best } : undefined,
      pastRaces,
    });
  }
  if (horses.length === 0) {
    throw new CardFetchError(scratched.length ? "このレースは取り止めになっています。" : "出走馬がまだ公開されていません。", 404);
  }
  horses.sort((a, b) => a.number - b.number);
  const venue = race["競馬場"], raceNumber = num(race["レース番号"]);
  return {
    date: isoDate(race["競走年月日"]), venue, trackName: venue, raceNumber,
    raceName: race["レース名"] || race["競走種類名称"] || `${raceNumber}R`,
    raceClass: race["条件"] || undefined,
    distance: num(race["距離"]),
    surface: toSurface(race["芝ダート区分"]),
    condition: toCondition(race["馬場"]),
    weather: race["天候"] || undefined,
    headCount: horses.length,
    startTime: toStart(race["発走時刻"]) || undefined,
    horses, scratched, weightReady,
    sourceUrl: "https://www.keiba.go.jp/",
  };
}

async function todaysRaces(): Promise<{ data: Daily; races: Row[] }> {
  const data = await getDaily();
  const ymd = todayJst().replace(/-/g, "");
  return { data, races: data.racelist.filter(r => r["競走年月日"] === ymd && NAR_TRACKS.includes(r["競馬場"])) };
}

/** 本日の地方開催。平地の開催がない日は空 */
export async function fetchMeetings(): Promise<Meeting[]> {
  const { races } = await todaysRaces();
  return NAR_TRACKS.filter(v => races.some(r => r["競馬場"] === v)).map(venue => ({ date: todayJst(), venue, label: venue }));
}

/** 前日以前の結果。月次ファイルに載っている分（直近14開催日）だけ */
async function pastResults(date: string): Promise<Month["results"]> {
  const [y, m] = date.split("-").map(Number);
  return (await getMonth(y, m, date.slice(0, 7) === todayJst().slice(0, 7))).results;
}

/** 指定した日の開催（結果の表示用） */
export async function fetchMeetingsOn(date: string): Promise<Meeting[]> {
  if (date >= todayJst()) return date === todayJst() ? fetchMeetings() : [];
  const keys = Object.keys(await pastResults(date)), ymd = date.replace(/-/g, "");
  return NAR_TRACKS.filter(v => keys.some(k => k.startsWith(`${v}|${ymd}|`))).map(venue => ({ date, venue, label: venue }));
}

async function racesAt(date: string, venue: string) {
  const { data, races } = await todaysRaces();
  const found = date === todayJst() ? races.filter(r => r["競馬場"] === venue) : [];
  if (found.length === 0) throw new CardFetchError(`${date} ${venue}の出馬表は、当日データにありません。`, 404);
  return { data, races: found.sort((a, b) => num(a["レース番号"]) - num(b["レース番号"])) };
}

export async function fetchRaces(date: string, venue: string): Promise<RaceSummary[]> {
  if (date < todayJst()) { // 前日以前は結果の出たレースだけ（月次データにはレース名を残していない）
    const prefix = `${venue}|${date.replace(/-/g, "")}|`;
    return Object.keys(await pastResults(date)).filter(k => k.startsWith(prefix))
      .map(k => ({ raceNumber: Number(k.slice(prefix.length)), name: "", startTime: "" })).sort((a, b) => a.raceNumber - b.raceNumber);
  }
  return (await racesAt(date, venue)).races.map(r => ({
    raceNumber: num(r["レース番号"]), name: r["レース名"] || r["競走種類名称"] || "", startTime: toStart(r["発走時刻"]),
  }));
}

export async function fetchCard(date: string, venue: string, raceNumber: number): Promise<RaceCard & { pastIncomplete: boolean }> {
  const { data, races } = await racesAt(date, venue);
  const race = races.find(r => num(r["レース番号"]) === raceNumber);
  if (!race) throw new CardFetchError(`${venue}${raceNumber}Rの出馬表が見つかりませんでした。`, 404);
  const key = raceKey(race);
  const past = await getPastRaces(date);
  const card = buildCard(race, data.horselist.filter(h => raceKey(h) === key), data.odds.filter(o => raceKey(o) === key), past.find);
  return { ...card, pastIncomplete: !past.complete };
}

/** レース結果。まだ確定していなければ null。前日以前は、毎日午前3時ごろまでに更新される月次ファイルから読む */
export async function fetchResult(date: string, venue: string, raceNumber: number): Promise<FetchedResult | null> {
  if (date === todayJst()) {
    const { data, races } = await racesAt(date, venue);
    const race = races.find(r => num(r["レース番号"]) === raceNumber);
    if (!race) throw new CardFetchError(`${venue}${raceNumber}Rが見つかりませんでした。`, 404);
    const key = raceKey(race);
    return buildResult(race, data.horselist.filter(h => raceKey(h) === key), data.payback.filter(p => raceKey(p) === key));
  }
  return (await pastResults(date))[`${venue}|${date.replace(/-/g, "")}|${raceNumber}`] ?? null;
}
