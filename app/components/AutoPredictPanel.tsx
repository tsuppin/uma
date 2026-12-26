"use client";
import { useCallback, useEffect, useState } from "react";
import { Race } from "../types";
import { Meeting, RaceCard, RaceSummary } from "../lib/cardTypes";
import { cardFromJraText, getCard, getMeetings, getRaces, Org } from "../lib/cardClient";

const CONDITIONS: Race["condition"][] = ["良", "稍重", "重", "不良"];
const WEEK = "日月火水木金土";

type OnPredict = (load: () => Promise<RaceCard>, condition?: Race["condition"]) => void;

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function dateLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${WEEK[new Date(y, m - 1, d).getDay()]})`;
}

export function Retry({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="alert alert-warning" role="alert">
      ⚠️ {text}
      <button type="button" className="btn btn-secondary btn-sm ml-8" onClick={onRetry}>再試行</button>
    </div>
  );
}

/** 開催とレースを選ぶだけで、出馬表の取り込みから予想まで行う */
function AutoSection({ org, title, busy, onPredict }: { org: Org; title: string; busy: boolean; onPredict: OnPredict }) {
  const [meetings, setMeetings] = useState<Meeting[] | null>(null);
  const [meetingError, setMeetingError] = useState("");
  const [selected, setSelected] = useState<Meeting | null>(null);
  const [races, setRaces] = useState<RaceSummary[] | null>(null);
  const [raceError, setRaceError] = useState("");

  const load = useCallback(() => getMeetings(org)
    .then(list => { setMeetings(list); setSelected(s => s ?? list[0] ?? null); })
    .catch(e => setMeetingError(message(e))), [org]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    getRaces(selected.date, selected.venue)
      .then(list => { if (active) setRaces(list); })
      .catch(e => { if (active) setRaceError(message(e)); });
    return () => { active = false; };
  }, [selected]);

  const choose = (m: Meeting) => {
    setRaceError("");
    setRaces(null);
    setSelected({ ...m });
  };

  return (
    <section className="card fade-in" aria-label={title}>
      <div className="card-header"><div className="card-title">{title}</div></div>
      {!meetings && !meetingError && <div className="text-muted fs-sm">開催を確認しています…</div>}
      {meetingError && <Retry text={meetingError} onRetry={() => { setMeetingError(""); void load(); }} />}
      {meetings?.length === 0 && <div className="text-muted fs-sm">公開中の開催はありません</div>}
      <div className="flex gap-8 mb-8" style={{ flexWrap: "wrap" }}>
        {meetings?.map(m => {
          const on = selected?.date === m.date && selected.venue === m.venue;
          return (
            <button key={m.date + m.venue} type="button" aria-pressed={on} disabled={busy}
              className={`btn ${on ? "btn-primary" : "btn-secondary"}`} onClick={() => choose(m)}>
              {org === "jra" ? `${dateLabel(m.date)} ${m.venue}` : m.venue}
            </button>
          );
        })}
      </div>
      {raceError && selected && <Retry text={raceError} onRetry={() => choose(selected)} />}
      {selected && !races && !raceError && <div className="text-muted fs-sm">レース一覧を読み込んでいます…</div>}
      {selected && races && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "8px" }}>
          {races.map(r => (
            <button key={r.raceNumber} type="button" className="btn btn-secondary" disabled={busy}
              style={{ display: "block", textAlign: "left", minHeight: "56px" }}
              onClick={() => onPredict(() => getCard(selected.date, selected.venue, r.raceNumber))}>
              <span className="fw-700">{r.raceNumber}R {r.startTime}</span>
              <span className="fs-xs text-secondary ellipsis" style={{ display: "block" }}>{r.name || "予想する"}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

async function readJraClipboard(): Promise<RaceCard> {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    throw new Error("クリップボードを読み取れませんでした。ブラウザの許可を確認するか、下の「貼り付けで登録」を使ってください。");
  }
  return cardFromJraText(text);
}

/** 予備: JRA公式の出馬表をコピーして予想する */
function JraCopySection({ busy, onPredict }: { busy: boolean; onPredict: OnPredict }) {
  const [condition, setCondition] = useState<Race["condition"]>("良");
  return (
    <details className="card fade-in">
      <summary className="fs-sm" style={{ cursor: "pointer" }}>JRAを自動で取り込めないとき（コピーして予想）</summary>
      <ol className="fs-sm mt-8 mb-8" style={{ paddingLeft: "1.4em", lineHeight: 1.9 }}>
        <li>JRAの出馬表を開いて、レースを選ぶ</li>
        <li>ページを長押し →「すべて選択」→「コピー」</li>
        <li>この画面に戻って「貼り付けて予想」</li>
      </ol>
      <div className="form-group">
        <label className="form-label" htmlFor="jra-condition">馬場状態</label>
        <select id="jra-condition" className="form-select w-auto" value={condition}
          onChange={e => setCondition(e.target.value as Race["condition"])}>
          {CONDITIONS.map(c => <option key={c}>{c}</option>)}
        </select>
      </div>
      <div className="flex gap-8" style={{ flexWrap: "wrap" }}>
        <a className="btn btn-secondary" href="https://www.jra.go.jp/keiba/" target="_blank" rel="noreferrer">① JRAの出馬表を開く ↗</a>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onPredict(readJraClipboard, condition)}>
          ② 📋 貼り付けて予想
        </button>
      </div>
    </details>
  );
}

export default function AutoPredictPanel({ busy, onPredict }: { busy: boolean; onPredict: OnPredict }) {
  return (
    <>
      <p className="fs-sm text-secondary mb-8">レースを押すと、出馬表を取り込んで予想します。</p>
      <AutoSection org="jra" title="🏇 JRA" busy={busy} onPredict={onPredict} />
      <AutoSection org="nar" title="🛰️ 地方競馬（本日分）" busy={busy} onPredict={onPredict} />
      <JraCopySection busy={busy} onPredict={onPredict} />
    </>
  );
}
