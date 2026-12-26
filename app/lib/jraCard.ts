// ==========================================
// JRA公式サイトの出馬表を取り込む（サーバー側専用）
//
// 出馬表トップ → 開催ごとのレース一覧 → 出馬表 の順にリンクをたどる。
// CNAME の末尾2桁は検査値なので自分では組み立てず、必ずページ内のリンクを使う。
// 予想ボタンを押したときだけ取得し、トップと一覧は数分間使い回す。
// ==========================================

import * as cheerio from "cheerio";
import iconv from "iconv-lite";
import { Horse, PastRace, Race } from "../types";
import { estimateStyle } from "./parser";

const ENDPOINT = "https://www.jra.go.jp/JRADB/accessD.html";
const TOP_CNAME = "pw01dli00/F3";
const LIST_TTL_MS = 5 * 60 * 1000;

export const JRA_VENUES: Record<string, string> = {
  "01": "札幌", "02": "函館", "03": "福島", "04": "新潟", "05": "東京",
  "06": "中山", "07": "中京", "08": "京都", "09": "阪神", "10": "小倉",
};

export interface JraMeeting { date: string; venue: string; label: string }
export interface JraRaceSummary { raceNumber: number; name: string; startTime: string }
export type JraCard = Omit<Race, "id" | "condition"> & { scratched: string[]; weightReady: boolean };

/** 画面にそのまま出せるメッセージを持つエラー */
export class JraFetchError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

interface Cname { cname: string; date: string; venue: string; kai: number; day: number; race: number }

// ---------- リンクの解析 ----------

/** ページ内の開催(drl)・出馬表(dde)リンクを取り出す */
export function extractCnames(html: string, kind: "drl" | "dde"): Cname[] {
  const re = kind === "drl"
    ? /pw01drl\d{2}(\d{2})(\d{4})(\d{2})(\d{2})()(\d{4})(\d{2})(\d{2})(?:\/|%2F)[0-9A-F]{2}/gi
    : /pw01dde\d{2}(\d{2})(\d{4})(\d{2})(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})(?:\/|%2F)[0-9A-F]{2}/gi;
  const found = new Map<string, Cname>();
  for (const m of html.matchAll(re)) {
    const venue = JRA_VENUES[m[1]];
    const cname = m[0].replace(/%2F/i, "/");
    if (!venue || found.has(cname)) continue;
    found.set(cname, {
      cname, venue, date: `${m[6]}-${m[7]}-${m[8]}`,
      kai: Number(m[3]), day: Number(m[4]), race: Number(m[5] || 0),
    });
  }
  return [...found.values()];
}

// ---------- 取得 ----------

async function fetchPage(cname: string, method: "GET" | "POST"): Promise<string> {
  let res: Response;
  try {
    res = await fetch(method === "GET" ? `${ENDPOINT}?CNAME=${cname}` : ENDPOINT, {
      method,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; keiba_app; personal use)",
        "Accept-Language": "ja",
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: method === "POST" ? new URLSearchParams({ cname }).toString() : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new JraFetchError("JRA公式サイトに接続できませんでした。通信状況を確認してください。");
  }
  if (!res.ok) throw new JraFetchError(`JRA公式サイトから取得できませんでした（HTTP ${res.status}）。`);
  const html = iconv.decode(Buffer.from(await res.arrayBuffer()), "cp932");
  if (html.includes("パラメータエラー")) {
    throw new JraFetchError("JRA公式サイトのリンクが無効になっています。もう一度お試しください。");
  }
  return html;
}

const cache = new Map<string, { at: number; html: string }>();

async function fetchListPage(cname: string): Promise<string> {
  const hit = cache.get(cname);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.html;
  const html = await fetchPage(cname, "POST");
  for (const [k, v] of cache) if (Date.now() - v.at >= LIST_TTL_MS) cache.delete(k);
  cache.set(cname, { at: Date.now(), html });
  return html;
}

async function getMeetings(): Promise<Cname[]> {
  const meetings = extractCnames(await fetchListPage(TOP_CNAME), "drl");
  if (meetings.length === 0) {
    cache.delete(TOP_CNAME);
    throw new JraFetchError("公開中のJRA出馬表が見つかりませんでした。", 404);
  }
  return meetings.sort((a, b) => a.date.localeCompare(b.date) || a.venue.localeCompare(b.venue));
}

async function getRaceList(date: string, venue: string) {
  const meeting = (await getMeetings()).find(m => m.date === date && m.venue === venue);
  if (!meeting) throw new JraFetchError(`${date} ${venue}の出馬表は、JRA公式サイトで公開されていません。`, 404);
  const html = await fetchListPage(meeting.cname);
  const links = extractCnames(html, "dde").filter(c => c.date === date && c.venue === venue);
  if (links.length === 0) {
    cache.delete(meeting.cname);
    throw new JraFetchError(`${date} ${venue}のレース一覧を読み取れませんでした。`);
  }
  return { html, links };
}

export async function fetchMeetings(): Promise<JraMeeting[]> {
  return (await getMeetings()).map(m => ({ date: m.date, venue: m.venue, label: `${m.kai}回${m.venue}${m.day}日` }));
}

export async function fetchRaces(date: string, venue: string): Promise<JraRaceSummary[]> {
  const { html, links } = await getRaceList(date, venue);
  return parseRaceList(html, links);
}

export async function fetchCard(date: string, venue: string, raceNumber: number): Promise<JraCard> {
  const { links } = await getRaceList(date, venue);
  const link = links.find(l => l.race === raceNumber);
  if (!link) throw new JraFetchError(`${venue}${raceNumber}Rの出馬表が見つかりませんでした。`, 404);
  const card = parseCard(await fetchPage(link.cname, "GET"));
  if (card.date !== date || card.venue !== venue || card.raceNumber !== raceNumber) {
    throw new JraFetchError("指定と違うレースの出馬表が返ってきたため、取り込みを中止しました。");
  }
  return { ...card, sourceUrl: `${ENDPOINT}?CNAME=${link.cname}` };
}

// ---------- 解析 ----------

const clean = (s: string) => s.replace(/[\s\u00a0\u3000]+/g, " ").trim();
const num = (s: string) => { const m = s.replace(/,/g, "").match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : 0; };
const stripMark = (s: string) => clean(s).replace(/^[▲△☆◇★]/, "").trim();
const toTime = (s: string) => { const m = s.match(/(\d{1,2})時(\d{2})分/); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : ""; };

function parseRaceList(html: string, links: Cname[]): JraRaceSummary[] {
  const $ = cheerio.load(html);
  const info = new Map<number, JraRaceSummary>();
  $("tr").each((_, el) => {
    const row = $(el);
    const race = extractCnames($.html(row), "dde")[0]?.race;
    if (!race || info.has(race)) return;
    const cell = row.find("td.race_name");
    const name = clean((cell.find(".stakes").length ? cell.find(".stakes") : cell).first().text());
    info.set(race, { raceNumber: race, name, startTime: toTime(row.find("td.time").text()) });
  });
  return [...new Set(links.map(l => l.race))].sort((a, b) => a - b)
    .map(r => info.get(r) || { raceNumber: r, name: "", startTime: "" });
}

function toSurface(s: string): Race["surface"] {
  if (s.includes("障")) return "障害";
  return s.replace(/^[（(]/, "").startsWith("芝") ? "芝" : "ダート";
}

function parsePast($: cheerio.CheerioAPI, el: Parameters<cheerio.CheerioAPI>[0]): PastRace | null {
  const td = $(el as never);
  const text = (sel: string) => clean(td.find(sel).first().text());
  const d = text(".date_line .date").match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  const result = text(".place_line .place").match(/^(\d+)\s*着/);
  if (!d || !result) return null; // 空欄、または中止・除外・取消

  const raceName = text(".race_line .name");
  const dist = text(".info_line2 .dist").match(/(\d+)\s*(ダ|芝|障)/);
  const condition = text(".info_line2 .condition");
  const corners = td.find(".corner_list li").map((_, li) => clean($(li).text())).get().filter(c => /^\d+$/.test(c));
  const fin = text(".info_line3 .fin").match(/^(.*?)\s*\(([-+]?[\d.]+)\)$/);
  return {
    date: `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}`,
    venue: text(".date_line .rc"),
    raceName,
    raceClass: td.find(".r_class img").attr("alt") || text(".r_class") || raceName,
    distance: dist ? Number(dist[1]) : 0,
    surface: dist?.[2] === "芝" ? "芝" : dist?.[2] === "障" ? "障害" : "ダート",
    condition: (["良", "稍重", "重", "不良"] as const).find(c => c === condition) || "良",
    result: Number(result[1]),
    headCount: num(text(".place_line .max")) || undefined,
    popularity: num(text(".place_line .pop")) || undefined,
    jockey: stripMark(text(".info_line1 .jockey")),
    jockeyWeight: num(text(".info_line1 .weight")) || undefined,
    time: text(".info_line2 .time"),
    weight: num(text(".info_line2 .h_weight")),
    passingPositions: corners.join("-"),
    corner4Position: corners.length ? Number(corners[corners.length - 1]) : undefined,
    last3fTime: text(".info_line3 .f3").replace(/^3F/, "").trim(),
    winnerName: fin?.[1] || text(".info_line3 .fin"),
    timeDiff: fin ? Number(fin[2]) : undefined,
    odds: 0,
    prize: 0,
  };
}

export function parseCard(html: string): JraCard {
  const $ = cheerio.load(html);
  const header = $(".race_header").first();
  const h = (sel: string) => clean(header.find(sel).first().text());

  const when = h(".cell.date").match(/(\d{4})年(\d{1,2})月(\d{1,2})日.*?\d+回\s*(\S+?)\s*\d+日/);
  const raceNumber = num(header.find(".race_number img").attr("alt") || h(".race_number"));
  const course = h(".cell.course").match(/([\d,]+)\s*メートル\s*(.*)$/);
  if (!when || !raceNumber || !course) {
    throw new JraFetchError("出馬表の形式を読み取れませんでした。JRA公式サイトの表示が変わった可能性があります。");
  }

  const horses: Horse[] = [];
  const scratched: string[] = [];
  let weightReady = true; // 全馬の当日馬体重が載っているか
  let undrawn = 0;
  // 2つ目以降の表（非当選・非抽選馬など）は出走馬ではない
  $("td.waku").first().closest("table").find("tr").each((_, el) => {
    const row = $(el);
    const cell = row.children("td.horse");
    const name = clean(cell.find(".name").first().text());
    if (!name) return;
    const own = row.clone();
    own.children("td.past").remove();
    own.find(".name, .owner, .breeder, .trainer, .family_line").remove();
    if (/取消|除外/.test(own.text())) { scratched.push(name); return; }

    const numberText = clean(row.children("td.num").text());
    const number = num(numberText);
    const frame = num(row.children("td.waku").find("img").attr("alt") || row.children("td.waku").text());
    if (!number || !frame) { undrawn++; return; }

    const t = (sel: string) => clean(cell.find(sel).first().text());
    const rider = row.children("td.jockey");
    const r = (sel: string) => clean(rider.find(sel).first().text());
    const pastRaces = row.children("td.past").map((_, td) => parsePast($, td as never)).get() as PastRace[];
    const age = r("p.age").match(/^(牡|牝|セン?|せん|騸)\s*(\d+)(?:\/(.+))?$/);
    const mare = cell.find(".family_line .mare").first().clone();
    const bms = clean(mare.find(".bloodmare").text()).replace(/^[（(]母の父[：:]/, "").replace(/[）)]$/, "");
    mare.find(".bloodmare").remove();
    const weight = t(".cell.weight").match(/(\d{3})\s*kg(?:\s*\(([-+±]?\d+)\))?/);
    if (!weight) weightReady = false;
    const sire = t(".family_line .sire").replace(/^父[：:]/, "").trim();
    const jockeyText = r("p.jockey");

    horses.push({
      id: `jra-${number}`,
      number, frame, name,
      gender: age?.[1] === "牡" || age?.[1] === "牝" ? age[1] : age ? "セン" : "牡",
      age: age ? Number(age[2]) : 0,
      coatColor: age?.[3] || "",
      // 当日の馬体重が未発表なら前走の値（手入力時と同じ扱い）
      weight: weight ? Number(weight[1]) : pastRaces[0]?.weight || 480,
      weightChange: weight?.[2] ? Number(weight[2].replace("±", "")) : 0,
      jockey: stripMark(jockeyText),
      jockeyWeight: num(r("p.weight")),
      trainer: t(".trainer a") || t(".trainer").replace(/[（(].*$/, "").trim(),
      stableLocation: t(".trainer .division").replace(/[（()）]/g, "") || undefined,
      owner: t(".owner"),
      breeder: t(".breeder"),
      sire, bms,
      dam: clean(mare.text()).replace(/^母[：:]/, "").trim(),
      bloodline: sire,
      style: estimateStyle(pastRaces),
      odds: num(t(".odds .num")) || undefined,
      popularity: num(t(".pop_rank")) || undefined,
      useBlinkers: /ブリンカー/.test(row.children("td.num, td.horse").find("img").map((_, i) => $(i).attr("alt") || "").get().join()) || undefined,
      pastRaces,
    });
  });

  if (undrawn > 0) throw new JraFetchError("枠順がまだ確定していません。確定後にもう一度お試しください。", 409);
  if (horses.length === 0) throw new JraFetchError("出走馬を読み取れませんでした。JRA公式サイトの表示が変わった可能性があります。");

  const title = header.find(".race_name").first();
  const grade = title.find("img").attr("alt");
  const raceClass = [h(".cell.category"), h(".cell.class")].filter(Boolean).join(" ");
  return {
    date: `${when[1]}-${when[2].padStart(2, "0")}-${when[3].padStart(2, "0")}`,
    venue: when[4], trackName: when[4], raceNumber,
    raceName: [clean(title.text()) || raceClass || `${raceNumber}R`, grade].filter(Boolean).join(" "),
    raceClass,
    distance: num(course[1]),
    surface: toSurface(course[2]),
    headCount: horses.length,
    startTime: toTime(h(".cell.time")) || undefined,
    horses, scratched, weightReady,
  };
}
