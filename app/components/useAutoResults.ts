import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, LearningPatch, Race, RaceResult } from "../types";
import { getResult } from "../lib/cardClient";
import { JRA_TRACKS, NAR_TRACKS, todayJst } from "../lib/cardTypes";
import { generateAILearningPatch } from "../lib/engine";
import { settleResult } from "../lib/settle";

const EVERY_MS = 5 * 60 * 1000;
const CONFIRM_MS = 10 * 60 * 1000;      // 発走から確定までの目安
const RETRY_PAST_MS = 6 * 3600 * 1000;  // 前日以前で読めなかったレースを試し直す間隔
const MAX_DAYS = { jra: 60, nar: 14 };  // さかのぼる日数

/** 予想済みで、発走から10分以上たった、結果のないレース */
export function isDue(race: Race, now = Date.now()): boolean {
  if (race.result || !race.predictions?.length) return false;
  const days = JRA_TRACKS.includes(race.venue) ? MAX_DAYS.jra : NAR_TRACKS.includes(race.venue) ? MAX_DAYS.nar : 0;
  const today = todayJst();
  const age = (Date.parse(today) - Date.parse(race.date)) / 86400000;
  if (!(age >= 0 && age <= days && days > 0)) return false;
  if (age > 0) return true;
  // 発走時刻が分からない当日のレースは、翌日になってから取りに行く
  return /^\d{1,2}:\d{2}$/.test(race.startTime || "") && now >= Date.parse(`${race.date}T${race.startTime!.padStart(5, "0")}:00+09:00`) + CONFIRM_MS;
}

/** 別のレースの結果を登録しないよう、馬番と馬名の組が登録内容と合うか確かめる */
function sameRace(race: Race, result: RaceResult): boolean {
  const names = new Map(race.horses.map(h => [h.number, h.name.replace(/\s/g, "")]));
  const same = result.result.filter(r => names.get(r.horseNumber) === r.horseName.replace(/\s/g, "")).length;
  return same * 2 > result.result.length;
}

export interface AutoResultStatus { running: boolean; registered: { label: string; hit: boolean }[]; problems: string[] }

/** アプリを開いている間、結果の出たレースを自動で取り込んで登録する */
export function useAutoResults(state: AppState, ready: boolean, busy: boolean,
  onResult: (race: Race, result: RaceResult, patch: LearningPatch | null) => void) {
  const live = useRef({ state, busy, onResult });
  const working = useRef(false);
  const retryAt = useRef(new Map<string, number>());
  const [status, setStatus] = useState<AutoResultStatus>({ running: false, registered: [], problems: [] });

  useEffect(() => { live.current = { state, busy, onResult }; });

  const run = useCallback(async (force = false) => {
    if (working.current) return;
    const now = Date.now();
    const due = live.current.state.races.filter(r => isDue(r, now) && (force || (retryAt.current.get(r.id) ?? 0) <= now));
    if (due.length === 0) return;
    working.current = true;
    setStatus(s => ({ ...s, running: true, problems: [] }));
    try {
      const failed: Record<string, number> = {};
      for (const race of due) {
        const org = NAR_TRACKS.includes(race.venue) ? "nar" : "jra";
        if ((failed[org] ?? 0) >= 2) continue; // 続けて失敗したら、相手のサイトを叩き続けない
        const label = `${race.venue}${race.raceNumber}R`;
        try {
          const fetched = await getResult(race.date, race.venue, race.raceNumber);
          failed[org] = 0;
          if (!fetched) continue; // 確定待ち。次の回で試す
          const result = settleResult(race, fetched);
          if (!sameRace(race, result)) throw new Error("登録した出走馬と結果が一致しないため、登録しませんでした。");
          const patch = await generateAILearningPatch(race, race.predictions!, result).catch(() => null);
          // 予想などの処理中に割り込むと、どちらかの変更が消えるので終わるまで待つ
          while (live.current.busy) await new Promise(r => setTimeout(r, 300));
          const latest = live.current.state.races.find(r => r.id === race.id);
          if (!latest || latest.result) continue;
          live.current.onResult(race, result, patch);
          setStatus(s => ({ ...s, registered: [...s.registered, { label, hit: Object.values(result.hits!).some(Boolean) }] }));
          await new Promise(r => setTimeout(r, 300)); // 画面側の状態が更新されてから次へ進む
        } catch (e) {
          failed[org] = (failed[org] ?? 0) + 1;
          if (race.date < todayJst()) retryAt.current.set(race.id, Date.now() + RETRY_PAST_MS);
          setStatus(s => ({ ...s, problems: [...s.problems, `${label}: ${e instanceof Error ? e.message : e}`] }));
        }
      }
    } finally {
      working.current = false;
      setStatus(s => ({ ...s, running: false }));
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    const tick = () => { if (document.visibilityState === "visible") void run(); };
    const first = setTimeout(tick, 500);
    const timer = setInterval(tick, EVERY_MS);
    document.addEventListener("visibilitychange", tick); // スマホで画面に戻ったとき
    return () => { clearTimeout(first); clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [ready, run]);

  return { status, run };
}
