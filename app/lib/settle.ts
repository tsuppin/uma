// レース結果の登録（的中判定・払戻の計算・成績とタグ集計への反映）
import { AppState, Formation, LearningPatch, Race, RaceResult } from "../types";
import type { FetchedResult } from "./cardTypes";
import { generateFormation, sortPredictions } from "./engine";
import { addLearningPatch, addResult, saveState } from "./storage";

type HitKey = "win" | "wide" | "trio" | "trifecta" | "quinella" | "exacta";
const BETS: { key: HitKey; type: Formation["type"]; ordered?: boolean }[] = [
  { key: "win", type: "win" }, { key: "wide", type: "wide" }, { key: "quinella", type: "quinella" },
  { key: "exacta", type: "exacta", ordered: true }, { key: "trio", type: "trifecta" }, { key: "trifecta", type: "trifecta_exact", ordered: true },
];
const comboKey = (numbers: number[], ordered?: boolean) => (ordered ? numbers : [...numbers].sort((a, b) => a - b)).join("-");

/** 払戻金の組番と買い目を照らし合わせる（同着でも正しく判定できる）。購入額は各買い目100円で計算する */
export function settleResult(race: Race, fetched: FetchedResult): RaceResult {
  const predictions = race.predictions ?? [];
  const hitTicketsMap: Record<HitKey, number[][]> = { win: [], wide: [], trio: [], trifecta: [], quinella: [], exacta: [] };
  let invested = 0, returned = 0;
  for (const { key, type, ordered } of predictions.length > 0 ? BETS : []) {
    const paid = new Map<string, number>();
    for (const r of fetched.refunds[key] ?? []) {
      const combo = "horse" in r ? r.horse : r.combination;
      paid.set(comboKey((combo.match(/\d+/g) ?? []).map(Number), ordered), r.payout);
    }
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
