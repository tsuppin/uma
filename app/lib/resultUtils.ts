import type { FetchedResult } from "./cardTypes";

const seconds = (s: string): number => {
  const m = s.match(/^(?:(\d+):)?(\d{1,2}\.\d)$/);
  return m ? Number(m[1] || 0) * 60 + Number(m[2]) : NaN;
};

/** 区間タイムの並びか（合計が勝ちタイムと合うか）を確かめてから使う。合わなければ空 */
export function checkedLaps(laps: string[], winTime: string): Pick<FetchedResult, "lapTimes" | "last3fTime" | "last4fTime"> {
  const values = laps.map(Number);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  if (laps.length < 4 || values.some(v => !(v > 0)) || !(Math.abs(sum(values) - seconds(winTime)) < 0.35)) return {};
  return { lapTimes: laps, last3fTime: sum(values.slice(-3)).toFixed(1), last4fTime: sum(values.slice(-4)).toFixed(1) };
}
