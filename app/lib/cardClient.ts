// 出馬表の取り込み（画面側）
//   JRA: netkeiba、地方: 公式のデータダウンロードから、サーバー経由で自動取得する
//   自動取得できないときのために、JRA公式の出馬表をコピーして読む方法も残している
import { Horse, Race } from "../types";
import { FetchedResult, JRA_TRACKS, Meeting, NAR_TRACKS, RaceCard, RaceSummary, todayJst, Win5Day } from "./cardTypes";
import { detectFormat, parseJRAOfficialText } from "./parser";
import { generateId } from "./storage";

async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}?${new URLSearchParams(params)}`, { cache: "no-store" });
  } catch {
    throw new Error("アプリのサーバーに接続できませんでした。");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new Error(body?.error || "出馬表を取り込めませんでした。");
  return body as T;
}

export type Org = "jra" | "nar";
const orgOf = (venue: string): Org => (NAR_TRACKS.includes(venue) ? "nar" : "jra");

export const getMeetings = (org: Org) => get<{ meetings: Meeting[] }>(`${org}/meetings`).then(r => r.meetings);
/** 指定した日の開催（結果の表示用） */
export const getMeetingsOn = (org: Org, date: string) => get<{ meetings: Meeting[] }>(`${org}/meetings`, { date }).then(r => r.meetings);
export const getRaces = (date: string, venue: string) =>
  get<{ races: RaceSummary[] }>(`${orgOf(venue)}/races`, { date, venue }).then(r => r.races);
export const getCard = (date: string, venue: string, race: number) =>
  get<{ card: RaceCard & { pastIncomplete?: boolean } }>(`${orgOf(venue)}/card`, { date, venue, race: String(race) }).then(r => r.card);

/** レース結果。まだ確定していなければ null */
export const getResult = (date: string, venue: string, race: number) =>
  get<{ result: FetchedResult | null }>(`${orgOf(venue)}/result`, { date, venue, race: String(race) }).then(r => r.result);

/** WIN5の対象レース（公開中の開催日ごと） */
export const getWin5Days = () => get<{ days: Win5Day[] }>("jra/win5").then(r => r.days);

/** JRA公式の出馬表ページをコピーしたテキストを読む */
export function cardFromJraText(text: string): RaceCard {
  if (!text.trim()) throw new Error("コピーした内容が空です。JRAの出馬表ページ全体をコピーしてください。");
  if (detectFormat(text) !== "jra_official") {
    throw new Error("JRA公式の出馬表ではないようです。レースの出馬表ページを開き、ページ全体をコピーしてください。");
  }
  const { condition, ...r } = parseJRAOfficialText(text);
  void condition; // 出馬表には当日の馬場状態が載っていない
  if (!r.date || !r.raceNumber || !r.distance || !JRA_TRACKS.includes(r.venue)) {
    throw new Error("レース情報を読み取れませんでした。ページの一部だけでなく、全体をコピーしてください。");
  }
  if (r.horses.length === 0) throw new Error("出走馬を読み取れませんでした。枠順の確定後に、ページ全体をコピーしてください。");
  return { ...r, trackName: r.venue };
}

/** 取り込んだ内容を、予想画面に出す一文にする */
export function describeCard(card: RaceCard & { pastIncomplete?: boolean }): string {
  const notes: string[] = [];
  if (card.scratched.length > 0) notes.push(`取消・除外: ${card.scratched.join("、")}`);
  const noOdds = card.horses.filter(h => !h.odds).length;
  if (noOdds > 0) notes.push(noOdds === card.horses.length ? "オッズは未発表です" : `${noOdds}頭のオッズがありません`);
  if (card.sourceUrl && !card.condition) notes.push("馬場状態は未発表です");
  if (card.pastIncomplete) notes.push("過去の成績を一部取り込めていません");
  return [`✅ ${NAR_TRACKS.includes(card.venue) ? "地方競馬公式" : card.sourceUrl ? "netkeiba" : "コピーしたJRA"}の出馬表を取り込みました（${card.horses.length}頭）`, ...notes].join(" / ");
}

/** 予想前に最新の出馬表へ更新できるレースか（結果入力前の、今日以降のJRAと本日の地方競馬） */
export function canRefresh(race: Race): boolean {
  if (race.result) return false;
  return JRA_TRACKS.includes(race.venue) ? race.date >= todayJst()
    : NAR_TRACKS.includes(race.venue) && race.date === todayJst();
}

export function newRaceFromCard(card: RaceCard, condition: Race["condition"]): Race {
  const { scratched, weightReady, ...race } = card;
  void scratched; void weightReady;
  // 公式データに馬場状態があればそれを使い、なければ画面で選んだものを使う
  return { ...race, id: generateId(), condition: card.condition ?? condition };
}

/** 登録済みのレースを最新の出馬表で更新する。手入力した馬場状態・風・調教などは残す */
export function mergeCard(race: Race, card: RaceCard): Race {
  const { scratched, weightReady, horses, ...info } = card;
  void scratched;
  const old = new Map(race.horses.map(h => [h.name, h]));
  return {
    ...race,
    ...info,
    condition: card.condition ?? race.condition,
    horses: horses.map(h => {
      const prev = old.get(h.name);
      if (!prev) return h;
      const known = Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined && v !== "")) as Partial<Horse>;
      // オッズ未発表の間は、手入力したオッズ・人気を消さない（known に含まれないため prev の値が残る）
      // 当日の馬体重が未発表の間は、登録済みの値を残す
      const weights = weightReady ? {} : { weight: prev.weight, weightChange: prev.weightChange };
      return { ...prev, ...known, ...weights, id: prev.id };
    }),
  };
}
