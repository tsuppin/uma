// ==========================================
// 確認版: netkeiba から JRA の出馬表を1レースだけ取得できるか試す（サーバー側専用）
//
// ボタンを押したときだけ、1秒あけて最大3ページを読む。断られたら(400/403など)そこで止め、
// 名乗りを変えたり繰り返したりはしない。取得したデータは保存も公開もしない（規約第14条: 私的利用の範囲）。
// ==========================================

import * as cheerio from "cheerio";
import iconv from "iconv-lite";
import { todayJst } from "./cardTypes";

const BASE = "https://race.netkeiba.com";
const REUSE_MS = 60 * 1000;

export interface CheckStep { name: string; status: number; ok: boolean; note: string }
export interface CheckReport {
  at: string; ok: boolean; steps: CheckStep[];
  race?: { id: string; name: string; horses: string[] };
  outline?: string[]; // 1頭目の欄の構造。本体の読み取りを正確に作るために使う
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

async function read(path: string): Promise<{ status: number; body: string }> {
  try {
    const res = await fetch(BASE + path, {
      headers: { "User-Agent": "keiba_app/1.0 (personal use)", "Accept-Language": "ja" },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const raw = Buffer.from(await res.arrayBuffer());
    const utf8 = raw.toString("utf8");
    return { status: res.status, body: utf8.includes("\uFFFD") ? iconv.decode(raw, "euc-jp") : utf8 };
  } catch {
    return { status: 0, body: "" };
  }
}

export function parseShutubaPast(html: string): { name: string; horses: string[]; outline: string[] } {
  const $ = cheerio.load(html);
  const rows = $("tr.HorseList");
  const horses = rows.map((_, el) => clean(
    ($(el).find(".Horse02").first().text() || $(el).find(".HorseName").first().text()))).get().filter(Boolean);
  const outline = rows.first().find("*").not("option").addBack().map((_, el) => {
    const own = clean($(el).contents().filter((_i, n) => n.type === "text").text());
    const cls = $(el).attr("class");
    return own ? `${$(el).prop("tagName")?.toLowerCase()}${cls ? "." + cls.trim().replace(/\s+/g, ".") : ""}: ${own.slice(0, 40)}` : "";
  }).get().filter(Boolean).slice(0, 120);
  return { name: clean($(".RaceName").first().text()), horses, outline };
}

let last: { at: number; report: CheckReport } | null = null;

export async function checkNetkeiba(): Promise<CheckReport> {
  if (last && Date.now() - last.at < REUSE_MS) return last.report;
  const report: CheckReport = { at: new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }), ok: false, steps: [] };
  last = { at: Date.now(), report };
  const step = (name: string, status: number, ok: boolean, note: string) => { report.steps.push({ name, status, ok, note }); return ok; };

  const list = await read(`/top/race_list_sub.html?kaisai_date=${todayJst().replace(/-/g, "")}`);
  const ids = [...new Set([...list.body.matchAll(/race_id=(\d{12})/g)].map(m => m[1]))];
  if (!step("レース一覧", list.status, list.status === 200 && ids.length > 0, `${ids.length}レース`)) return report;

  await wait(1000);
  const id = ids[ids.length - 1]; // 発走前の可能性が高い、最後のレース
  const page = await read(`/race/shutuba_past.html?race_id=${id}`);
  const card = parseShutubaPast(page.body);
  report.race = { id, name: card.name, horses: card.horses };
  report.outline = card.outline;
  if (!step("出馬表", page.status, page.status === 200 && card.horses.length > 0, `${card.horses.length}頭`)) return report;

  await wait(1000);
  const odds = await read(`/api/api_get_jra_odds.html?type=1&locale=ja&race_id=${id}&action=update`);
  const oddsOk = odds.status === 200 && odds.body.includes('"odds"');
  step("オッズ", odds.status, oddsOk, oddsOk ? clean(odds.body).slice(0, 160) : "読み取れません（発売前の可能性）");
  report.ok = true;
  return report;
}
