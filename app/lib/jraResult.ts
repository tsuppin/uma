// JRAのレース結果と払戻金を netkeiba から取り込む（サーバー側専用）
// 取得の作法と利用条件は jraCard.ts と同じ
import * as cheerio from "cheerio";
import { CardFetchError, FetchedResult, todayJst } from "./cardTypes";
import { racesAt, read, reuse } from "./jraCard";
import { checkedLaps } from "./resultUtils";

type Refunds = NonNullable<FetchedResult["refunds"]>;
type Cell = Parameters<ReturnType<typeof cheerio.load>>[0];

const clean = (s: string) => s.replace(/[\s\u00a0\u3000]+/g, " ").trim();
const toNum = (s: string) => Number(s.replace(/,/g, "")) || 0;

// 券種 → 1組の頭数と、着順どおりに並べる（→）か
const BETS: Record<string, { key: keyof Refunds; size: number; ordered?: boolean }> = {
  "単勝": { key: "win", size: 1 }, "複勝": { key: "place", size: 1 },
  "枠連": { key: "bracketQuinella", size: 2 }, "馬連": { key: "quinella", size: 2 }, "ワイド": { key: "wide", size: 2 },
  "馬単": { key: "exacta", size: 2, ordered: true },
  "3連複": { key: "trio", size: 3 }, "3連単": { key: "trifecta", size: 3, ordered: true },
};

/** 結果ページを読む。着順か払戻金がまだ出ていなければ null */
export function parseResult(html: string): FetchedResult | null {
  const $ = cheerio.load(html);
  // 要素の境目で数字がつながらないよう、文字の断片ごとに空白で区切る
  const pieces = (el: Cell): string => {
    const out: string[] = [];
    const walk = (node: Cell) => $(node).contents().each((_, c) => {
      if (c.type === "text") out.push($(c).text()); else walk(c);
    });
    walk(el);
    return clean(out.join(" ").normalize("NFKC"));
  };

  const table = $("#All_Result_Table").first();
  const heads = table.find("tr").first().find("th").map((_, th) => $(th).text().replace(/\s/g, "")).get();
  const col = (name: string) => heads.findIndex(h => h.startsWith(name));
  const at = {
    rank: col("着順"), number: col("馬番"), name: col("馬名"), kinryo: col("斤量"), jockey: col("騎手"), time: col("タイム"),
    margin: col("着差"), pop: col("人気"), odds: col("単勝オッズ"), last3f: col("後3F"), passing: col("コーナー"),
    trainer: col("厩舎"), weight: col("馬体重"),
  };
  const prizes = clean($(".RaceData02").first().text()).match(/本賞金\s*[:：]\s*([\d,.]+)\s*万円/)?.[1].split(",").map(Number) ?? [];

  const result: FetchedResult["result"] = [];
  table.find("tr").each((_, tr) => {
    const cells = $(tr).children("td");
    const t = (i: number) => (i < 0 ? "" : clean(cells.eq(i).text()));
    const rank = Number(t(at.rank).match(/^\d+/)?.[0]); // 中止・除外・取消・失格は数字にならない
    const number = Number(t(at.number));
    if (!rank || !number) return;
    const weight = t(at.weight).match(/(\d{3})\s*(?:\(([-+±]?\d+)\))?/);
    result.push({
      rank, horseNumber: number,
      horseName: clean(cells.eq(at.name).find("a").first().text()) || t(at.name),
      time: t(at.time), margin: t(at.margin) || undefined,
      odds: Number(t(at.odds)) || 0, popularity: Number(t(at.pop)) || undefined,
      jockey: t(at.jockey).replace(/^[▲△☆◇★]\s*/, ""), jockeyWeight: Number(t(at.kinryo)) || undefined,
      trainer: t(at.trainer), last3f: t(at.last3f) || undefined, passing: t(at.passing) || undefined,
      weight: weight ? Number(weight[1]) : undefined, weightChange: weight?.[2] ? Number(weight[2].replace("±", "")) : undefined,
      prize: prizes[rank - 1] || 0,
    });
  });

  const refunds: Record<string, unknown[]> = {};
  $("tr").each((_, tr) => {
    const bet = BETS[clean($(tr).children("th").first().text()).normalize("NFKC")];
    const cells = $(tr).children("td");
    if (!bet || cells.length < 3) return;
    const numbers = pieces(cells[0]).match(/\d+/g)?.map(Number) ?? [];
    const payouts = [...pieces(cells[1]).matchAll(/([\d,]+)\s*円/g)].map(m => toNum(m[1]));
    const pops = [...pieces(cells[2]).matchAll(/([\d,]+)\s*人気/g)].map(m => toNum(m[1]));
    if (payouts.length === 0) return;
    if (numbers.length !== payouts.length * bet.size) throw new CardFetchError("払戻金を読み取れませんでした。netkeibaの表示が変わった可能性があります。");
    refunds[bet.key] = payouts.map((payout, i) => {
      const combo = numbers.slice(i * bet.size, (i + 1) * bet.size).join(bet.ordered ? "→" : "-");
      const name = bet.size === 1 ? "horse" : bet.key === "bracketQuinella" ? "bracket" : "combination";
      return { [name]: combo, payout, popularity: pops[i] ?? 0 };
    });
  });
  if (!result.some(r => r.rank === 1) || !refunds.win) return null;
  result.sort((a, b) => a.rank - b.rank || a.horseNumber - b.horseNumber);

  const corners = $(".Corner_Num tr").map((_, tr) => {
    const label = clean($(tr).children("th").first().text()).normalize("NFKC").match(/^(\d)コーナー/)?.[1];
    const order = clean($(tr).children("td").first().text());
    return label && order ? `${label}角: ${order}` : null;
  }).get();
  const laps = $(".Race_HaronTime tr").map((_, tr) => [checkedLaps($(tr).children("td").map((_i, td) => clean($(td).text())).get(), result[0].time)])
    .get().find(l => l.lapTimes);
  return { result, refunds: refunds as Refunds, cornerPassings: corners.length ? corners : undefined, ...laps };
}

const resultCache = reuse<FetchedResult | null>(60 * 1000);

/** まだ確定していなければ null */
export async function fetchResult(date: string, venue: string, raceNumber: number): Promise<FetchedResult | null> {
  const race = (await racesAt(date, venue)).find(r => r.raceNumber === raceNumber);
  if (!race) throw new CardFetchError(`${venue}${raceNumber}Rが見つかりませんでした。`, 404);
  const found = await resultCache(race.id, async () => parseResult(await read(`/race/result.html?race_id=${race.id}`)));
  // 前日以前なのに読めないのは「確定待ち」ではないので、黙って待ち続けない
  if (!found && date < todayJst()) throw new CardFetchError(`${date} ${venue}${raceNumber}Rの結果を読み取れませんでした（中止、またはnetkeibaの表示変更の可能性があります）。`);
  return found;
}
