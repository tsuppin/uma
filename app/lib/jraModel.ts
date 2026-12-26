// JRAの3着以内確率と1着の確率（機械学習モデル）
//   ml/jra_pooled.py と同じ計算を画面側で行う。特徴量を変えるときは両方を直すこと。
//   モデル本体の jraModel.json は `python ml/jra_pooled.py --export-app` で書き出す。
import { Horse, PastRace, Race } from "../types";
import { JRA_TRACKS } from "./cardTypes";
import data from "./jraModel.json";

interface Tree { f: number[]; t: number[]; d: number[]; l: number[]; r: number[]; v: number[] }
interface Model {
  features: string[]; coef: number[]; intercept: number;
  jockey_te: Record<string, number>; jockey_mean: number; trees: Tree[];
}
const { top3, win } = data as unknown as { top3: Model; win: Model };
const KNOWN = Object.keys(top3.jockey_te);
const isKnown = (name: string) => Object.hasOwn(top3.jockey_te, name);

// 単勝の「買い候補」の基準（ml/jra_pooled.py の BUY_MIN_EV, BUY_MAX_ODDS と同じ）
// 2023〜25年の検証で回収率は約86%。100%を超える基準ではない
const BUY_MIN_EV = 0.85;
const BUY_MAX_ODDS = 20;

export const isJra = (race: Race): boolean => JRA_TRACKS.includes(race.venue);
const hasOdds = (h: Horse): boolean => Number(h.odds) >= 1;

/** オッズが土台のモデルなので、半分以上の馬のオッズが出るまでは予想しない */
export const waitingForOdds = (race: Race): boolean =>
  isJra(race) && race.horses.filter(hasOdds).length * 2 < Math.max(race.horses.length, 1);

/** 騎手名を学習データの表記（4文字まで）に合わせる */
export function matchJockey(name: string | undefined): string {
  const full = (name || "").normalize("NFKC").replace(/[\s▲△☆◇★]/g, "");
  if (!full) return "";
  const short = full.replace(/^[A-Z]\./, "");
  const exact = [full, full.slice(0, 4), short, short.slice(0, 4)].find(isKnown);
  if (exact) return exact;
  // 「Mデムーロ」のように点が省かれた表記
  const dotless = KNOWN.find(k => k.includes(".") && full.startsWith(k.replace(".", "")));
  if (dotless) return dotless;
  // 出馬表では「川田」「横山武」のように略されるので、1人に絞れるときだけ補う
  const candidates = short.length >= 2 ? KNOWN.filter(k => k.startsWith(short)) : [];
  return candidates.length === 1 ? candidates[0] : full;
}

const num = (v: unknown): number => (v === undefined || v === null || v === "" || !Number(v) ? NaN : Number(v));
const mean = (xs: number[]): number => {
  const ok = xs.filter(x => !Number.isNaN(x));
  return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN;
};
const min = (xs: number[]): number => {
  const ok = xs.filter(x => !Number.isNaN(x));
  return ok.length ? Math.min(...ok) : NaN;
};
const days = (date: string | undefined): number => {
  const m = date?.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000 : NaN;
};

/** 1着との差（秒）。1着のときは2着との差が入っているので 0 にする */
const behind = (p: PastRace | undefined): number => {
  if (!p) return NaN;
  if (p.result === 1) return 0;
  return p.timeDiff === undefined || p.timeDiff === null ? NaN : Math.min(Math.abs(p.timeDiff), 10);
};

function treeValue(tree: Tree, x: number[]): number {
  let node = 0;
  while (node >= 0) {
    let v = x[tree.f[node]];
    let left: boolean;
    if (Number.isNaN(v) && tree.d[node] !== 0) {
      left = tree.d[node] === 1;
    } else {
      if (Number.isNaN(v)) v = 0;
      left = v <= tree.t[node];
    }
    node = left ? tree.l[node] : tree.r[node];
  }
  return tree.v[~node];
}

/** 馬番 → モデルが出す確率。オッズのない馬は含めない */
function probabilities(race: Race, model: Model): Map<number, number> {
  const out = new Map<number, number>();
  if (waitingForOdds(race)) return out;
  const horses = race.horses.filter(hasOdds);
  const total = horses.reduce((sum, h) => sum + 1 / Number(h.odds), 0);

  for (const h of horses) {
    const odds = Number(h.odds);
    const imp = 1 / odds / total;
    const past = (h.pastRaces || []).filter(p => p.result > 0).slice(0, 3);
    const [p1, p2, p3] = past;
    const jockey = matchJockey(h.jockey);
    const td = [behind(p1), behind(p2), behind(p3)];
    const rel = [p1, p2, p3].map(p => num(p?.result) / num(p?.headCount));
    const gapDays = p1 ? days(race.date) - days(p1.date) : NaN;
    const f: Record<string, number> = {
      frame: h.frame, number: h.number, kinryo: num(h.jockeyWeight), odds,
      pop: num(h.popularity) || 1 + horses.filter(o => Number(o.odds) < odds).length,
      age: num(h.age), sex: h.gender === "牡" ? 0 : h.gender === "牝" ? 1 : 2,
      jockey_te: isKnown(jockey) ? model.jockey_te[jockey] : model.jockey_mean,
      imp, heads: horses.length, has_prev: p1 ? 1 : 0,
    };
    if (p1) {
      Object.assign(f, {
        p_res: num(p1.result), p_pop: num(p1.popularity), p_td: td[0], p_heads: num(p1.headCount),
        p_rel: rel[0], p_gap: num(p1.result) - num(p1.popularity),
        p_weeks: Math.round(gapDays / 7), p_weight: num(p1.weight),
        p_jockey_changed: jockey !== matchJockey(p1.jockey) ? 1 : 0,
        p_venue_changed: race.venue !== p1.venue ? 1 : 0,
        p_kinryo_diff: num(h.jockeyWeight) - num(p1.jockeyWeight),
        p2_res: num(p2?.result), p2_td: td[1], p2_pop: num(p2?.popularity),
        p3_res: num(p3?.result), p3_td: td[2],
        m_td: mean(td), m_rel: mean(rel), b_td: min(td),
      });
    }
    const x = model.features.map(name => f[name] ?? NaN);
    const [a, b, c] = model.coef;
    let raw = a * Math.log(odds) + b * Math.log(imp) + c * horses.length + model.intercept;
    for (const tree of model.trees) raw += treeValue(tree, x);
    out.set(h.number, 1 / (1 + Math.exp(-raw)));
  }
  return out;
}

/** 馬番 → 3着以内確率 */
export const jraProbabilities = (race: Race): Map<number, number> => probabilities(race, top3);

/** 馬番 → 1着の確率（レース内の合計を1にそろえる） */
export function jraWinProbabilities(race: Race): Map<number, number> {
  const probs = probabilities(race, win);
  const total = [...probs.values()].reduce((a, b) => a + b, 0);
  return new Map([...probs].map(([number, p]) => [number, p / total]));
}

/** 馬番 → 単勝の期待値（1着の確率×オッズ）と、買い候補かどうか */
export function jraWinValues(race: Race): Map<number, { ev: number; buy: boolean }> {
  const odds = new Map(race.horses.map(h => [h.number, Number(h.odds)]));
  return new Map([...jraWinProbabilities(race)].map(([number, p]) => {
    const o = odds.get(number)!;
    const ev = p * o;
    return [number, { ev, buy: ev >= BUY_MIN_EV && o < BUY_MAX_ODDS }];
  }));
}
