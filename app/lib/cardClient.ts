// 出馬表の取り込みAPI（JRA・地方）を画面側から呼ぶ
import { Horse, Race } from "../types";
import { JRA_TRACKS, Meeting, NAR_TRACKS, RaceCard, RaceSummary, todayJst } from "./cardTypes";
import { generateId } from "./storage";

export type Org = "jra" | "nar";
export const SOURCE_NAME: Record<Org, string> = { jra: "JRA公式", nar: "地方競馬公式" };
export const orgOf = (venue: string): Org => (NAR_TRACKS.includes(venue) ? "nar" : "jra");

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

export const getMeetings = (org: Org) => get<{ meetings: Meeting[] }>(`${org}/meetings`).then(r => r.meetings);
export const getRaces = (date: string, venue: string) =>
  get<{ races: RaceSummary[] }>(`${orgOf(venue)}/races`, { date, venue }).then(r => r.races);
export const getCard = (date: string, venue: string, race: number) =>
  get<{ card: RaceCard & { pastIncomplete?: boolean } }>(`${orgOf(venue)}/card`, { date, venue, race: String(race) }).then(r => r.card);

/** 取り込んだ内容を、予想画面に出す一文にする */
export function describeCard(card: RaceCard & { pastIncomplete?: boolean }): string {
  const notes: string[] = [];
  if (card.scratched.length > 0) notes.push(`取消・除外: ${card.scratched.join("、")}`);
  const noOdds = card.horses.filter(h => !h.odds).length;
  if (noOdds > 0) notes.push(noOdds === card.horses.length ? "オッズは未発表です" : `${noOdds}頭のオッズがありません`);
  if (card.pastIncomplete) notes.push("過去の成績を一部取り込めていません");
  return [`✅ ${SOURCE_NAME[orgOf(card.venue)]}の出馬表を取り込みました（${card.horses.length}頭）`, ...notes].join(" / ");
}

/** 予想前に最新の出馬表へ更新できるレースか（結果入力前の、今日以降のJRAと本日の地方） */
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
