"use client";
import { useEffect, useState } from "react";
import { FetchedResult, Meeting, RaceSummary, todayJst } from "../lib/cardTypes";
import { getMeetingsOn, getRaces, getResult } from "../lib/cardClient";
import { dateLabel, message, Retry } from "./AutoPredictPanel";

const EVERY_MS = 5 * 60 * 1000;
const CONFIRM_MS = 10 * 60 * 1000; // 発走から確定までの目安
const PAUSE_MS = 500;              // 続けて取るときの間隔
const DAYS_BACK = 14;

const BETS = [
  ["win", "単勝"], ["place", "複勝"], ["bracketQuinella", "枠連"], ["quinella", "馬連"],
  ["wide", "ワイド"], ["exacta", "馬単"], ["trio", "3連複"], ["trifecta", "3連単"],
] as const;

// 確定した結果は変わらないので、画面を切り替えても取り直さない
const saved = new Map<string, FetchedResult>();
const keyOf = (m: Meeting, race: number) => `${m.date}|${m.venue}|${race}`;

const shift = (date: string, n: number) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

/** 発走から10分以上たったか。時刻が分からない前日以前のレースは、終わったものとして扱う */
function finished(date: string, race: RaceSummary): boolean {
  if (date !== todayJst()) return date < todayJst();
  return !!race.startTime && Date.now() >= Date.parse(`${date}T${race.startTime}:00+09:00`) + CONFIRM_MS;
}

function ResultCard({ race, result, ended }: { race: RaceSummary; result?: FetchedResult; ended: boolean }) {
  const line = (key: typeof BETS[number][0]) => (result?.refunds[key] ?? []).map(r => {
    const combo = "horse" in r ? r.horse : "bracket" in r ? r.bracket : r.combination;
    return `${combo}　${r.payout.toLocaleString()}円`;
  });
  return (
    <div className="bg-surface rounded-8 p-14 border">
      <div className="fw-700">{race.raceNumber}R {race.name} <span className="fs-xs text-muted">{race.startTime}</span></div>
      {!result && <div className="fs-sm text-muted">{ended ? "⏳ 確定待ち" : "発走前"}</div>}
      {result && (
        <>
          <div className="mt-8 mb-8">
            {result.result.filter(r => r.rank <= 3).map(r => (
              <div key={r.horseNumber} className="fs-sm" style={{ lineHeight: 1.8 }}>
                <span className={r.rank === 1 ? "fw-700 text-gold" : "fw-600"}>{r.rank}着 {r.horseNumber}番 {r.horseName}</span>
                <span className="fs-xs text-muted">　{r.popularity ? `${r.popularity}人気 ` : ""}{r.jockey}</span>
              </div>
            ))}
          </div>
          <div className="fs-sm">単勝 {line("win").join("、")}</div>
          <div className="fs-sm">3連複 {line("trio").join("、") || "-"}</div>
          <details className="mt-8">
            <summary className="fs-sm text-secondary" style={{ cursor: "pointer" }}>全着順・全払戻</summary>
            {BETS.map(([key, label]) => line(key).map((text, i) => <div key={key + i} className="fs-sm">{label} {text}</div>))}
            <div className="mt-8">
              {result.result.map(r => (
                <div key={r.horseNumber} className="fs-xs">{r.rank}着 {r.horseNumber}番 {r.horseName}　{r.time}{r.last3f ? `（上がり${r.last3f}）` : ""}</div>
              ))}
            </div>
          </details>
        </>
      )}
    </div>
  );
}

/** 1つの競馬場の結果。開いている間、終わったレースから順に自動で取り込む */
function VenueResults({ meeting }: { meeting: Meeting }) {
  const [races, setRaces] = useState<RaceSummary[] | null>(null);
  const [, redraw] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);

  useEffect(() => {
    let active = true, working = false;
    let list: RaceSummary[] | null = null;
    const run = async () => {
      if (working || document.visibilityState !== "visible") return;
      working = true;
      try {
        list ??= await getRaces(meeting.date, meeting.venue);
        if (!active) return;
        setRaces(list);
        const todo = list.filter(r => finished(meeting.date, r) && !saved.has(keyOf(meeting, r.raceNumber)));
        if (todo.length > 0) setLoading(true);
        let lastError = "", failures = 0;
        for (const r of todo.reverse()) { // 新しいレースから
          if (!active) return;
          try {
            const result = await getResult(meeting.date, meeting.venue, r.raceNumber);
            if (result) saved.set(keyOf(meeting, r.raceNumber), result);
            failures = 0;
          } catch (e) {
            lastError = `${r.raceNumber}R: ${message(e)}`;
            if (++failures >= 2) break; // 続けて失敗したら、相手のサイトを叩き続けない
          }
          if (active) redraw(n => n + 1);
          await new Promise(done => setTimeout(done, PAUSE_MS));
        }
        if (active) setError(lastError);
      } catch (e) {
        if (active) setError(message(e));
      } finally {
        working = false;
        if (active) setLoading(false);
      }
    };
    const tick = () => void run();
    tick();
    const timer = setInterval(tick, EVERY_MS);
    document.addEventListener("visibilitychange", tick); // スマホで画面に戻ったとき
    return () => { active = false; clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [meeting, round]);

  return (
    <>
      {error && <Retry text={error} onRetry={() => { setError(""); setRound(n => n + 1); }} />}
      {(loading || (!races && !error)) && <div className="text-muted fs-sm mb-8" role="status">🔄 結果を取り込んでいます…</div>}
      <div className="flex flex-col gap-12">
        {[...(races ?? [])].reverse().map(r => (
          <ResultCard key={r.raceNumber} race={r} result={saved.get(keyOf(meeting, r.raceNumber))} ended={finished(meeting.date, r)} />
        ))}
      </div>
    </>
  );
}

/** ある日の開催から競馬場を選ぶ */
function DayResults({ date }: { date: string }) {
  const [meetings, setMeetings] = useState<Meeting[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [venue, setVenue] = useState("");
  const [round, setRound] = useState(0);

  useEffect(() => {
    let active = true;
    // 片方が取れなくても、もう片方は表示する
    void Promise.allSettled([getMeetingsOn("jra", date), getMeetingsOn("nar", date)]).then(([jra, nar]) => {
      if (!active) return;
      setMeetings([jra, nar].flatMap(r => (r.status === "fulfilled" ? r.value : [])));
      setErrors([["JRA", jra], ["地方", nar]].flatMap(([label, r]) =>
        typeof r === "object" && r.status === "rejected" ? [`${label}: ${message(r.reason)}`] : []));
    });
    return () => { active = false; };
  }, [date, round]);

  const selected = meetings?.find(m => m.venue === venue) ?? meetings?.[0];
  return (
    <>
      {errors.map(e => <Retry key={e} text={e} onRetry={() => { setErrors([]); setMeetings(null); setRound(n => n + 1); }} />)}
      {!meetings && <div className="text-muted fs-sm">開催を確認しています…</div>}
      {meetings?.length === 0 && errors.length === 0 && <div className="text-muted fs-sm">この日の結果はありません</div>}
      <div className="flex gap-8 mb-16" style={{ flexWrap: "wrap" }}>
        {meetings?.map(m => (
          <button key={m.venue} type="button" aria-pressed={m === selected}
            className={`btn ${m === selected ? "btn-primary" : "btn-secondary"}`} onClick={() => setVenue(m.venue)}>{m.venue}</button>
        ))}
      </div>
      {selected && <VenueResults key={selected.venue} meeting={selected} />}
    </>
  );
}

/** レース結果の一覧。予想していないレースも見られる（成績・回収率には含めない） */
export default function ResultsPanel() {
  const today = todayJst();
  const [date, setDate] = useState(today);
  return (
    <div className="fade-in">
      <div className="section-header"><h2 className="section-title">🏁 レース結果</h2></div>
      <div className="flex items-center gap-12 mb-16">
        <button type="button" className="btn btn-secondary" disabled={date <= shift(today, -DAYS_BACK)} onClick={() => setDate(shift(date, -1))}>← 前日</button>
        <span className="fw-700">{dateLabel(date)}</span>
        <button type="button" className="btn btn-secondary" disabled={date >= today} onClick={() => setDate(shift(date, 1))}>翌日 →</button>
      </div>
      <DayResults key={date} date={date} />
      <p className="fs-xs text-muted mt-8">発走の10分後から5分ごとに自動で確認します。ここに出る結果は、予想の成績や回収率には含めません。</p>
    </div>
  );
}
