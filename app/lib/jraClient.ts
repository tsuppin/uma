// JRA取り込みAPIを画面側から呼ぶ
import { Horse, Race } from "../types";
import type { JraCard, JraMeeting, JraRaceSummary } from "./jraCard";
import { generateId } from "./storage";

const JRA_TRACKS = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"];

async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/jra/${path}?${new URLSearchParams(params)}`, { cache: "no-store" });
  } catch {
    throw new Error("アプリのサーバーに接続できませんでした。");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new Error(body?.error || "出馬表を取り込めませんでした。");
  return body as T;
}

export const getMeetings = () => get<{ meetings: JraMeeting[] }>("meetings").then(r => r.meetings);
export const getRaces = (date: string, venue: string) =>
  get<{ races: JraRaceSummary[] }>("races", { date, venue }).then(r => r.races);
export const getCard = (date: string, venue: string, race: number) =>
  get<{ card: JraCard }>("card", { date, venue, race: String(race) }).then(r => r.card);

export function todayJst(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
}

/** 予想前に最新の出馬表へ更新できるレースか（結果入力前の、今日以降のJRA） */
export function canRefresh(race: Race): boolean {
  return !race.result && JRA_TRACKS.includes(race.venue) && race.date >= todayJst();
}

export function newRaceFromCard(card: JraCard, condition: Race["condition"]): Race {
  const { scratched, weightReady, ...race } = card;
  void scratched; void weightReady;
  return { ...race, id: generateId(), condition };
}

/** 登録済みのレースを最新の出馬表で更新する。手入力した馬場状態・風・調教などは残す */
export function mergeCard(race: Race, card: JraCard): Race {
  const { scratched, weightReady, horses, ...info } = card;
  void scratched;
  const old = new Map(race.horses.map(h => [h.name, h]));
  return {
    ...race,
    ...info,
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
