// 機械学習の順位だけで決める買い目（JRA）
import { Formation, Prediction, Race } from "../types";

export const hasModelRanking = (predictions: Prediction[]): boolean => predictions.some(p => p.prob !== undefined);

const GUIDE = "控除率があるため、過去レースの検証でも長期の回収率は100%に届いていません。無理のない金額にしてください。";

export function generateModelFormation(predictions: Prediction[], type: Formation["type"], race?: Race): Formation {
  const order = predictions.filter(p => p.prob !== undefined)
    .sort((a, b) => b.prob! - a.prob! || a.horseNumber - b.horseNumber).map(p => p.horseNumber);
  const axis = order.slice(0, 3);
  const others = order.slice(3, 7);
  const [a, b, c] = axis;
  const [d, e] = others;

  let raw: (number | undefined)[][] = [];
  let col1: (number | undefined)[] = [a];
  let col2: (number | undefined)[] | undefined;
  let col3: (number | undefined)[] | undefined;
  let strategy = "";
  let limitPoints = 1;
  const ordered = type === "exacta" || type === "trifecta_exact";

  if (type === "win" || type === "place") {
    raw = [[a]];
    strategy = "3着内確率が1位の馬の1点です。";
  } else if (type === "wide") {
    raw = [[a, b], [a, c], [b, c]];
    col1 = col2 = axis;
    limitPoints = 3;
    strategy = "3着内確率の上位3頭を総当たりにした3点です。";
  } else if (type === "quinella") {
    raw = [[a, b], [a, c], [b, c], [a, d], [a, e]];
    col2 = [b, c, d, e];
    limitPoints = 5;
    strategy = "上位3頭の総当たり3点と、1位から4・5位への2点です。";
  } else if (type === "exacta") {
    raw = [[a, b], [a, c], [a, d], [a, e], [b, a]];
    col2 = [b, c, d, e];
    limitPoints = 5;
    strategy = "1位を1着に固定して2〜5位へ流す4点と、1位・2位の裏目1点です。";
  } else if (type === "trifecta_exact") {
    raw = [[a, b, c], [a, b, d], [a, c, b], [a, c, d]];
    col2 = [b, c];
    col3 = [b, c, d];
    limitPoints = 4;
    strategy = "1位を1着、2・3位を2着に置き、3着に2〜4位を置く4点です。";
  } else {
    raw = [[a, b, c], ...others.map(x => [a, b, x]), ...others.slice(0, 3).map(x => [a, c, x])];
    col2 = [b, c];
    col3 = [c, ...others];
    limitPoints = 8;
    strategy = "1位を軸に、2・3位と4〜7位を組み合わせた最大8点です。";
  }

  const nums = (xs: (number | undefined)[]) => xs.filter((n): n is number => n !== undefined);
  const tickets = raw.filter(t => t.every(n => n !== undefined))
    .map(t => (ordered ? nums(t) : nums(t).sort((x, y) => x - y)));

  // 合成オッズの目安（単勝オッズの積からの概算。従来の計算と同じ）
  const odds = new Map((race?.horses || []).map(h => [h.number, h.odds || 10]));
  const inverse = tickets.reduce((sum, t) => {
    const product = t.reduce((p, n) => p * (odds.get(n) || 10), 1);
    return sum + 1 / Math.max(product / (t.length === 3 ? 4 : t.length === 2 ? 2 : 1), 1.1);
  }, 0);
  const syntheticOdds = inverse > 0 ? Math.round(10 / inverse) / 10 : 0;
  const skip = type === "win" && predictions.find(p => p.horseNumber === a)?.winBuy === false;
  const thin = tickets.length > 0 && syntheticOdds < 2;

  return {
    type, col1: nums(col1), col2: col2 && nums(col2), col3: col3 && nums(col3),
    tickets, totalPoints: tickets.length, limitPoints,
    axisHorses: axis, darkHorses: others, syntheticOdds, strategy,
    riskLevel: thin || skip ? "risk" : type === "win" || type === "place" || type === "wide" ? "safe" : "normal",
    stakeGuide: GUIDE,
    warningMessage: skip ? "この馬の単勝は、期待値が基準に届かないか、オッズが20倍以上のため「見送り」です。" : thin ? "合成オッズの目安が2倍未満です。的中しても利益が小さいか、元本割れになる可能性があります。" : undefined,
  };
}
