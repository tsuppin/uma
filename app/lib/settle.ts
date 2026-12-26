// レース結果の登録（的中判定・払戻の計算・成績とタグ集計への反映）
import { AppState, Formation, LearningPatch, Race, RaceResult } from "../types";
import type { FetchedResult } from "./cardTypes";
import { sortPredictions } from "./engine";
import { generateFormation } from "./formation";
import { addLearningPatch, addResult, saveState } from "./storage";

type HitKey = "win" | "wide" | "trio" | "trifecta" | "quinella" | "exacta";
const BETS: { key: HitKey; type: Formation["type"]; ordered?: boolean }[] = [
  { key: "win", type: "win" }, { key: "wide", type: "wide" }, { key: "quinella", type: "quinella" },
  { key: "exacta", type: "exacta", ordered: true }, { key: "trio", type: "trifecta" }, { key: "trifecta", type: "trifecta_exact", ordered: true },
];
const comboKey = (numbers: number[], ordered?: boolean) => (ordered ? numbers : [...numbers].sort((a, b) => a - b)).join("-");

/** 組番ごとの払戻金（100円あたり） */
function payouts(refunds: RaceResult["refunds"], key: HitKey, ordered?: boolean): Map<string, number> {
  const paid = new Map<string, number>();
  for (const r of refunds?.[key] ?? []) {
    const combo = "horse" in r ? r.horse : r.combination;
    paid.set(comboKey((combo.match(/\d+/g) ?? []).map(Number), ordered), r.payout);
  }
  return paid;
}

/** 払戻金の組番と買い目を照らし合わせる（同着でも正しく判定できる）。購入額は各買い目100円で計算する */
export function settleResult(race: Race, fetched: FetchedResult): RaceResult {
  const predictions = race.predictions ?? [];
  const hitTicketsMap: Record<HitKey, number[][]> = { win: [], wide: [], trio: [], trifecta: [], quinella: [], exacta: [] };
  let invested = 0, returned = 0;
  for (const { key, type, ordered } of predictions.length > 0 ? BETS : []) {
    const paid = payouts(fetched.refunds, key, ordered);
    const tickets = generateFormation(predictions, type, race).tickets;
    invested += tickets.length * 100;
    for (const t of tickets) {
      const payout = paid.get(comboKey(t, ordered));
      if (payout === undefined) continue;
      hitTicketsMap[key].push(t);
      returned += payout;
    }
  }
  const hit = (k: HitKey) => hitTicketsMap[k].length > 0;
  return {
    ...fetched, raceId: race.id,
    hits: { win: hit("win"), wide: hit("wide"), trio: hit("trio"), trifecta: hit("trifecta"), quinella: hit("quinella"), exacta: hit("exacta") },
    hitTickets: hitTicketsMap.trio, hitTicketsMap,
    profit: returned, invested, learningApplied: false,
  };
}

export interface BetTotal { races: number; points: number; hits: number; invested: number; returned: number }
export type BetRow = HitKey | "winBuy";

/**
 * 買い方ごとの購入額と払戻（各100円で計算）。winBuy は「買い」の付いた馬の単勝だけを買った場合。
 * 購入額と払戻がそろっている、自動取得の結果だけを数える
 */
export function betTotals(races: Race[]): Record<BetRow, BetTotal> {
  const zero = (): BetTotal => ({ races: 0, points: 0, hits: 0, invested: 0, returned: 0 });
  const out: Record<BetRow, BetTotal> = { win: zero(), winBuy: zero(), wide: zero(), quinella: zero(), exacta: zero(), trio: zero(), trifecta: zero() };
  for (const race of races) {
    const result = race.result, predictions = race.predictions ?? [];
    if (!result?.refunds || result.invested === undefined || predictions.length === 0) continue;
    const add = (row: BetRow, key: HitKey, tickets: number[][], ordered?: boolean) => {
      if (tickets.length === 0) return;
      const paid = payouts(result.refunds, key, ordered);
      const won = tickets.map(t => paid.get(comboKey(t, ordered))).filter(p => p !== undefined);
      const total = out[row];
      total.races++;
      total.points += tickets.length;
      total.hits += won.length > 0 ? 1 : 0;
      total.invested += tickets.length * 100;
      total.returned += won.reduce((a, b) => a + b, 0);
    };
    for (const { key, type, ordered } of BETS) add(key, key, generateFormation(predictions, type, race).tickets, ordered);
    add("winBuy", "win", predictions.filter(p => p.winBuy).map(p => [p.horseNumber]));
  }
  return out;
}

/** 結果を登録し、◎のタグを競馬場別に集計する */
export function registerResult(base: AppState, race: Race, result: RaceResult, patch: LearningPatch | null): AppState {
  let next = addResult(base, result);
  if (patch) next = addLearningPatch(next, patch);
  const top = sortPredictions(race.predictions ?? [])[0];
  const tags = top?.tags || top?.aptitudeTags || [];
  if (!top || tags.length === 0) return next;

  const rank = result.result.find(r => r.horseNumber === top.horseNumber)?.rank ?? 99;
  const win = rank === 1 ? 1 : 0, top3 = rank <= 3 ? 1 : 0;
  const venue = race.venue || race.trackName || "不明";
  const stats = [...(next.tagStats || [])];
  for (const tag of tags) {
    const i = stats.findIndex(t => t.tag === tag && t.venue === venue);
    const old = i >= 0 ? stats[i] : { fired: 0, win: 0, top3: 0 };
    const sum = { fired: old.fired + 1, win: old.win + win, top3: old.top3 + top3 };
    const row = { tag, venue, ...sum, hitRate: sum.top3 / sum.fired, winRate: sum.win / sum.fired };
    if (i >= 0) stats[i] = row; else stats.push(row);
  }
  next = { ...next, tagStats: stats };
  saveState(next);
  return next;
}
