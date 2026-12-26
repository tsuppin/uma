// 買い目（JRA・地方共通）。予想の順位だけで決める
//   1レース8点: 単勝1・馬単2・馬連1・ワイド1・3連単2・3連複1
import { Formation, Prediction, Race } from "../types";
import { sortPredictions } from "./engine";

export const hasModelRanking = (predictions: Prediction[]): boolean => predictions.some(p => p.prob !== undefined);

const GUIDE = "控除率があるため、買い続けると回収率は100%を下回りやすくなります。無理のない金額にしてください。";

export function generateFormation(predictions: Prediction[], type: Formation["type"] = "trifecta", race?: Race): Formation {
  // 機械学習の予想では、オッズがなく確率を出せない馬は買わない
  const byModel = hasModelRanking(predictions);
  const order = sortPredictions(byModel ? predictions.filter(p => p.prob !== undefined) : predictions);
  const [a, b, c] = order.map(p => p.horseNumber) as (number | undefined)[];

  const plans: Record<Exclude<Formation["type"], "win5">, { tickets: (number | undefined)[][]; cols: (number | undefined)[][]; strategy: string }> = {
    win: { tickets: [[a]], cols: [[a]], strategy: "予想1位の馬の1点です。" },
    place: { tickets: [[a]], cols: [[a]], strategy: "予想1位の馬の1点です。" },
    quinella: { tickets: [[a, b]], cols: [[a], [b]], strategy: "予想1位と2位の1点です。" },
    wide: { tickets: [[a, b]], cols: [[a], [b]], strategy: "予想1位と2位の1点です。" },
    exacta: { tickets: [[a, b], [b, a]], cols: [[a, b], [a, b]], strategy: "予想1位→2位と、その裏の2位→1位の2点です。" },
    trifecta: { tickets: [[a, b, c]], cols: [[a], [b], [c]], strategy: "予想1〜3位の1点です。" },
    trifecta_exact: { tickets: [[a, b, c], [a, c, b]], cols: [[a], [b, c], [b, c]], strategy: "予想1位を1着に固定し、2着と3着に2位・3位を入れ替えて置く2点です。" },
  };
  const { strategy, ...plan } = plans[type === "win5" ? "win" : type]; // WIN5は win5Tickets.ts で決める
  const ordered = type === "exacta" || type === "trifecta_exact";
  const nums = (xs: (number | undefined)[]) => xs.filter((n): n is number => n !== undefined);
  const tickets = plan.tickets.filter(t => t.every(n => n !== undefined))
    .map(t => (ordered ? nums(t) : nums(t).sort((x, y) => x - y)));
  const [col1, col2, col3] = plan.cols.map(nums);

  // 合成オッズの目安（単勝オッズの積からの概算）
  const odds = new Map((race?.horses || []).map(h => [h.number, h.odds || 10]));
  const inverse = tickets.reduce((sum, t) => {
    const product = t.reduce((p, n) => p * (odds.get(n) || 10), 1);
    return sum + 1 / Math.max(product / (t.length === 3 ? 4 : t.length === 2 ? 2 : 1), 1.1);
  }, 0);
  const syntheticOdds = inverse > 0 ? Math.round(10 / inverse) / 10 : 0;
  const skip = type === "win" && order[0]?.winBuy === false;
  const thin = tickets.length > 0 && syntheticOdds < 2;

  return {
    type, col1, col2, col3,
    tickets, totalPoints: tickets.length, limitPoints: plan.tickets.length,
    axisHorses: [...new Set(tickets.flat())], darkHorses: [], syntheticOdds, strategy,
    riskLevel: thin || skip ? "risk" : type === "win" || type === "place" || type === "wide" ? "safe" : "normal",
    stakeGuide: GUIDE,
    warningMessage: skip ? "この馬の単勝は、期待値が基準に届かないか、オッズが20倍以上のため「見送り」です。"
      : thin ? "合成オッズの目安が2倍未満です。的中しても利益が小さいか、元本割れになる可能性があります。" : undefined,
  };
}
