// ==========================================
// JRAの出馬表を netkeiba から取り込む（サーバー側専用）
//
// 利用者がボタンを押したレースだけを読む。一覧は10分、出馬表は30秒使い回す。
// 断られたら(400/403など)そこで止め、名乗りを変えたり繰り返したりはしない。
// 利用は私的利用の範囲（netkeiba利用規約 第14条・第15条）。取得したデータをリポジトリに保存しないこと。
// ==========================================

import * as cheerio from "cheerio";
import iconv from "iconv-lite";
import { Horse, PastRace, Race } from "../types";
import { CardFetchError, JRA_TRACKS, Meeting, RaceCard, RaceSummary, todayJst } from "./cardTypes";
import { estimateStyle } from "./parser";

const BASE = "https://race.netkeiba.com";
const LIST_MS = 10 * 60 * 1000;
const CARD_MS = 30 * 1000;
const PAUSE_AFTER_REFUSAL_MS = 60 * 1000;

const clean = (s: string) => s.replace(/[\s\u00a0\u3000]+/g, " ").trim();
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

// ---------- 取得 ----------

let refusal: { at: number; error: CardFetchError } | null = null;

export async function read(path: string): Promise<string> {
  if (refusal && Date.now() - refusal.at < PAUSE_AFTER_REFUSAL_MS) throw refusal.error;
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      headers: { "User-Agent": "keiba_app/1.0 (personal use)", "Accept-Language": "ja" },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new CardFetchError("netkeibaに接続できませんでした。少し待ってからお試しください。");
  }
  if (!res.ok) {
    const error = new CardFetchError(`netkeibaから取得できませんでした（HTTP ${res.status}）。1分ほど待ってからお試しください。`);
    refusal = { at: Date.now(), error };
    throw error;
  }
  const raw = Buffer.from(await res.arrayBuffer());
  const utf8 = raw.toString("utf8");
  return utf8.includes("\uFFFD") ? iconv.decode(raw, "euc-jp") : utf8;
}

/** 同じ内容を一定時間使い回し、同時に押されても1回だけ取得する */
export function reuse<T>(ms: number) {
  const store = new Map<string, { at: number; job: Promise<T> }>();
  return (key: string, work: () => Promise<T>): Promise<T> => {
    const hit = store.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.job;
    for (const [k, v] of store) if (Date.now() - v.at >= ms) store.delete(k);
    const job = work();
    store.set(key, { at: Date.now(), job });
    job.catch(() => store.delete(key));
    return job;
  };
}

// ---------- レース一覧 ----------

export interface Listed extends RaceSummary { id: string; venue: string; win5?: boolean }

export function parseList(html: string): Listed[] {
  const $ = cheerio.load(html);
  const found = new Map<string, Listed>();
  $("a[href*='race_id=']").each((_, el) => {
    const id = $(el).attr("href")?.match(/race_id=(\d{12})/)?.[1];
    // 5・6桁目が競馬場コード（01=札幌 … 10=小倉）。JRA_TRACKS と同じ並び
    const venue = id ? JRA_TRACKS_BY_CODE[id.slice(4, 6)] : undefined;
    if (!id || !venue) return;
    const item = $(el).closest(".RaceList_DataItem");
    const box = item.length ? item : $(el);
    const race = found.get(id) || { id, venue, raceNumber: Number(id.slice(10)), name: "", startTime: "" };
    race.name ||= clean(box.find(".ItemTitle").first().text());
    race.startTime ||= box.find(".RaceList_Itemtime").first().text().match(/\d{1,2}:\d{2}/)?.[0].padStart(5, "0") || "";
    if (box.find(".Icon_GradeType13").length > 0) race.win5 = true; // WIN5対象の印
    found.set(id, race);
  });
  return [...found.values()].sort((a, b) => a.raceNumber - b.raceNumber);
}

const JRA_TRACKS_BY_CODE: Record<string, string> = {
  "01": "札幌", "02": "函館", "03": "福島", "04": "新潟", "05": "東京",
  "06": "中山", "07": "中京", "08": "京都", "09": "阪神", "10": "小倉",
};

const listCache = reuse<Listed[]>(LIST_MS);
export const getList = (date: string) => listCache(date, async () =>
  parseList(await read(`/top/race_list_sub.html?kaisai_date=${date.replace(/-/g, "")}`)));

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 今日と明日の開催。どちらもなければ次の土日 */
export async function fetchMeetings(): Promise<Meeting[]> {
  const today = todayJst();
  const collect = async (dates: string[]) => {
    const seen = new Set<string>();
    const out: Meeting[] = [];
    for (const date of dates) {
      for (const r of await getList(date)) {
        const key = r.id.slice(0, 10); // 年・場・回・日。開催のない日に別の日の一覧が返っても重複させない
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ date, venue: r.venue, label: r.venue });
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || JRA_TRACKS.indexOf(a.venue) - JRA_TRACKS.indexOf(b.venue));
  };
  const near = await collect([today, addDays(today, 1)]);
  if (near.length > 0) return near;
  const saturday = addDays(today, 6 - new Date(`${today}T00:00:00Z`).getUTCDay());
  return collect([saturday, addDays(saturday, 1)]);
}

/** 指定した日の開催（結果の表示用） */
export async function fetchMeetingsOn(date: string): Promise<Meeting[]> {
  const list = await getList(date);
  return JRA_TRACKS.filter(v => list.some(r => r.venue === v)).map(venue => ({ date, venue, label: venue }));
}

export async function racesAt(date: string, venue: string): Promise<Listed[]> {
  const list = (await getList(date)).filter(r => r.venue === venue);
  if (list.length === 0) throw new CardFetchError(`${date} ${venue}の出馬表は、まだ公開されていません。`, 404);
  return list;
}

export async function fetchRaces(date: string, venue: string): Promise<RaceSummary[]> {
  return (await racesAt(date, venue)).map(({ raceNumber, name, startTime }) => ({ raceNumber, name, startTime }));
}

// ---------- 出馬表 ----------

function toCondition(s: string | undefined): Race["condition"] | undefined {
  if (!s) return undefined;
  if (s.startsWith("不")) return "不良";
  if (s.startsWith("稍")) return "稍重";
  return s === "重" || s === "良" ? s : undefined;
}

const toSurface = (s: string): Race["surface"] => (s.startsWith("障") ? "障害" : s.startsWith("芝") ? "芝" : "ダート");
const dropMark = (s: string) => clean(s).replace(/^[▲△☆◇★]\s*/, "");

function parsePast($: cheerio.CheerioAPI, el: Parameters<typeof $>[0]): PastRace | null {
  const td = $(el);
  const text = (sel: string) => clean(td.find(sel).first().text());
  const when = text(".Data01").match(/(\d{4})\.(\d{2})\.(\d{2})\s*(\S*)/);
  const result = text(".Data01 .Num");
  if (!when || !/^\d+$/.test(result)) return null; // 空欄、または中止・除外・取消
  const venue = when[4].replace(new RegExp(`${result}$`), "");

  const title = td.find(".Data02").first().clone();
  const grade = clean(title.find(".Icon_GradeType").text());
  title.find(".Icon_GradeType").remove();
  const raceName = clean(title.text());
  const course = text(".Data05").match(/(芝|ダ|障)\D{0,2}(\d{3,4})(?:\([^)]*\))?\s*((?:\d:)?\d{1,2}\.\d)?/);
  const field = text(".Data03").match(/(\d+)頭\s*(\d+)番\s*(\d+)?人?\s*(.*?)\s*(\d{2}(?:\.\d)?)?$/);
  const run = text(".Data06");
  const passing = run.match(/^\d+(?:-\d+)*/)?.[0] || "";
  const fin = text(".Data07").match(/^(.*?)\s*\(([-+]?\d+\.\d)\)$/);
  return {
    date: `${when[1]}-${when[2]}-${when[3]}`,
    venue,
    raceName,
    raceClass: grade || raceName,
    distance: course ? Number(course[2]) : 0,
    surface: toSurface(course?.[1] || "ダ"),
    condition: toCondition(text(".Data05 strong")) || "良",
    result: Number(result),
    headCount: field ? Number(field[1]) : undefined,
    popularity: field?.[3] ? Number(field[3]) : undefined,
    jockey: dropMark(field?.[4] || ""),
    jockeyWeight: field?.[5] ? Number(field[5]) : undefined,
    time: course?.[3] || "",
    weight: Number(run.match(/(\d{3})\s*\([-+±]?\d+\)/)?.[1] || run.match(/\)\s*(\d{3})\b/)?.[1] || 0),
    passingPositions: passing,
    corner4Position: passing ? Number(passing.split("-").pop()) : undefined,
    last3fTime: run.match(/\((\d{2}\.\d)\)/)?.[1] || "",
    winnerName: fin?.[1] || text(".Data07"),
    // 勝ったときは2着との差がマイナスで入るので、大きさだけを使う
    timeDiff: fin ? Math.abs(Number(fin[2])) : undefined,
    odds: 0,
    prize: 0,
  };
}

const SCRATCHED = -3; // オッズAPIで取消・除外を表す値

/** 単勝オッズAPI {"data":{"odds":{"1":{"01":["4.2","","2"]}}}} */
export function parseOdds(body: string): Map<number, { odds: number; popularity: number }> {
  const out = new Map<number, { odds: number; popularity: number }>();
  try {
    const table = JSON.parse(body)?.data?.odds?.["1"] as Record<string, string[]> | undefined;
    for (const [number, [odds, , popularity]] of Object.entries(table || {})) {
      const value = Number(String(odds).replace(/,/g, ""));
      if (value >= 1 || value === SCRATCHED) out.set(Number(number), { odds: value, popularity: Number(popularity) || 0 });
    }
  } catch { /* 発売前などで形が違うときはオッズなしとして扱う */ }
  return out;
}

export function parseCard(html: string, race: Listed, date: string, odds: ReturnType<typeof parseOdds>): RaceCard {
  const $ = cheerio.load(html);
  const info = $(".RaceData01").first();
  const text = clean(info.text());
  const course = text.match(/(芝|ダ|障)\D{0,3}(\d{3,4})\s*m/);
  if (!course) throw new CardFetchError("レース情報を読み取れませんでした。netkeibaの表示が変わった可能性があります。");
  const going = clean(info.find(".Item03, .Item04").first().text()).match(/(不良|稍重|不|稍|重|良)$/)?.[1]
    || text.match(/馬場\s*[:：]\s*(不良|稍重|不|稍|重|良)/)?.[1];

  const horses: Horse[] = [];
  const scratched: string[] = [];
  let weightReady = true;
  let undrawn = 0;
  $("tr.HorseList").each((_, el) => {
    const row = $(el);
    const t = (sel: string) => clean(row.find(sel).first().text());
    const name = t(".Horse02 a");
    // 末尾に「[馬記号] 馬名」という画面用のひな形の行があるので、馬のページへのリンクがある行だけ読む
    if (!name || !/\/horse\/\w*\d/.test(row.find(".Horse02 a").attr("href") || "")) return;
    if (row.hasClass("Cancel") || /取消|除外/.test(clean(row.children("td.Horse_Select, td.Cancel_Txt").not(":has(select)").text()) + t(".Cancel_Txt"))) {
      scratched.push(name);
      return;
    }
    const number = Number(clean(row.children("td.Waku").first().text())) || 0;
    if (odds.get(number)?.odds === SCRATCHED) { scratched.push(name); return; }
    const frame = Number(clean(row.children("td[class^='Waku']").first().text())) || 0;
    if (!number || !frame) { undrawn++; return; }

    const pastRaces = row.children("td.Past").map((_i, td) => parsePast($, td)).get() as PastRace[];
    const age = t(".Barei").match(/^(牡|牝|セン?|せん|騸)\s*(\d+)\s*(.*)$/);
    const stable = t(".Horse05").match(/^(.+?)・(.+)$/);
    const weight = t(".Horse07 .Weight").match(/(\d{3})\s*kg(?:\s*\(([-+±]?\d+)\))?/);
    if (!weight) weightReady = false;
    const rider = row.children("td.Jockey");
    const kinryo = rider.find("span").map((_i, s) => clean($(s).text())).get().find(s => /^\d{2}\.\d$/.test(s));
    const sire = t(".Horse01");
    const o = odds.get(number);
    horses.push({
      id: `jra-${number}`,
      number, frame, name,
      gender: age?.[1] === "牡" || age?.[1] === "牝" ? age[1] : age ? "セン" : "牡",
      age: age ? Number(age[2]) : 0,
      coatColor: age?.[3] || "",
      // 当日の馬体重が未発表なら前走の値
      weight: weight ? Number(weight[1]) : pastRaces[0]?.weight || 480,
      weightChange: weight?.[2] ? Number(weight[2].replace("±", "")) : 0,
      jockey: dropMark(clean(rider.find("a").first().text())),
      jockeyWeight: kinryo ? Number(kinryo) : 55,
      trainer: stable?.[2] || t(".Horse05"),
      stableLocation: stable?.[1],
      owner: "", // 出馬表に載っていない
      sire,
      dam: t(".Horse03"),
      bms: t(".Horse04").replace(/^[(（]|[)）]$/g, ""),
      bloodline: sire,
      style: estimateStyle(pastRaces),
      odds: o?.odds,
      popularity: o?.popularity || undefined,
      useBlinkers: row.find(".Horse02 .Mark").text().includes("B") || undefined,
      pastRaces,
    });
  });
  if (undrawn > 0) throw new CardFetchError("枠順がまだ確定していません。確定後にもう一度お試しください。", 409);
  if (horses.length === 0) throw new CardFetchError("出走馬を読み取れませんでした。netkeibaの表示が変わった可能性があります。");

  // 今回の騎手は「長岡」、過去走は「長岡禎仁」と書かれるので、特定できるときは正式名にそろえる
  const fullNames = [...new Set(horses.flatMap(h => h.pastRaces.map(p => p.jockey)).filter(Boolean))];
  for (const h of horses) {
    if (!h.jockey) continue;
    const own = h.pastRaces.find(p => p.jockey.startsWith(h.jockey))?.jockey;
    const others = fullNames.filter(n => n.startsWith(h.jockey));
    h.jockey = own || (others.length === 1 ? others[0] : h.jockey);
  }

  const classes = $(".RaceData02").first().find("span").map((_, s) => clean($(s).text())).get();
  return {
    date, venue: race.venue, trackName: race.venue, raceNumber: race.raceNumber,
    raceName: clean($(".RaceName").first().text()) || race.name || `${race.raceNumber}R`,
    raceClass: classes.slice(3, 5).join(" ").normalize("NFKC") || undefined,
    distance: Number(course[2]),
    surface: toSurface(course[1]),
    condition: toCondition(going),
    weather: text.match(/天候\s*[:：]\s*(\S+)/)?.[1] || info.find("[class*='Icon_Weather']").attr("aria-label") || undefined,
    temporaryFencePosition: course[1] === "芝" ? text.match(/m[^/]*?\b([A-D])\b/)?.[1] : undefined,
    headCount: horses.length,
    ...(race.win5 && { isWin5: true }), // 印がないときは手動の設定を残すため、項目ごと省く
    startTime: text.match(/(\d{1,2}:\d{2})\s*発走/)?.[1] || race.startTime || undefined,
    horses, scratched, weightReady,
    sourceUrl: `${BASE}/race/shutuba.html?race_id=${race.id}`,
  };
}

const cardCache = reuse<RaceCard>(CARD_MS);

export async function fetchCard(date: string, venue: string, raceNumber: number): Promise<RaceCard> {
  const race = (await racesAt(date, venue)).find(r => r.raceNumber === raceNumber);
  if (!race) throw new CardFetchError(`${venue}${raceNumber}Rの出馬表が見つかりませんでした。`, 404);
  return cardCache(race.id, async () => {
    const page = await read(`/race/shutuba_past.html?race_id=${race.id}`);
    await wait(500);
    // オッズだけ取れないときは、オッズなしで続ける（画面にも表示する）
    const odds = await read(`/api/api_get_jra_odds.html?type=1&locale=ja&race_id=${race.id}&action=update`)
      .then(parseOdds, () => new Map());
    return parseCard(page, race, date, odds);
  });
}
