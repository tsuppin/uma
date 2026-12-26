// 出馬表の取り込み（JRA・地方）で共通の型
import { Race, RaceResult } from "../types";

export interface Meeting { date: string; venue: string; label: string }
export interface RaceSummary { raceNumber: number; name: string; startTime: string }

/** ある開催日のWIN5対象レース（発走順の5レース）。特定できない日は races が空で、error に理由が入る */
export interface Win5Day { date: string; races: (RaceSummary & { venue: string })[]; error?: string }

export type RaceCard = Omit<Race, "id" | "condition"> & {
  condition?: Race["condition"]; // 公式データに馬場状態があるとき（地方）だけ入る
  scratched: string[];           // 取消・除外の馬名
  weightReady: boolean;          // 全馬の当日馬体重が載っているか
};

/** 取り込んだレース結果。払戻金まで出たものだけを扱う */
export type FetchedResult = Pick<RaceResult, "result" | "lapTimes" | "last3fTime" | "last4fTime" | "cornerPassings"> & {
  refunds: NonNullable<RaceResult["refunds"]>;
};

/** 画面にそのまま出せるメッセージを持つエラー */
export class CardFetchError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

export const JRA_TRACKS = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"];
// ばんえい（帯広）は平地の予想ロジックの対象外
export const NAR_TRACKS = ["門別", "盛岡", "水沢", "浦和", "船橋", "大井", "川崎", "金沢", "笠松", "名古屋", "園田", "姫路", "高知", "佐賀"];

export function todayJst(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
}
