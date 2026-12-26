"use client";
import { useCallback, useEffect, useState } from "react";
import { Race } from "../types";
import type { JraMeeting, JraRaceSummary } from "../lib/jraCard";
import { getMeetings, getRaces, todayJst } from "../lib/jraClient";

const CONDITIONS: Race["condition"][] = ["良", "稍重", "重", "不良"];
const WEEK = "日月火水木金土";

function dateLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${WEEK[new Date(y, m - 1, d).getDay()]})`;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 開催とレースを選ぶだけで、出馬表の取り込みから予想まで行う */
export default function JraAutoPanel({ busy, onPredict }: {
  busy: boolean;
  onPredict: (date: string, venue: string, raceNumber: number, condition: Race["condition"]) => void;
}) {
  const [meetings, setMeetings] = useState<JraMeeting[] | null>(null);
  const [selected, setSelected] = useState<JraMeeting | null>(null);
  const [races, setRaces] = useState<JraRaceSummary[] | null>(null);
  const [condition, setCondition] = useState<Race["condition"]>("良");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    getMeetings()
      .then(list => {
        if (!active) return;
        setMeetings(list);
        setSelected(list.find(m => m.date >= todayJst()) || list[list.length - 1]);
      })
      .catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    getRaces(selected.date, selected.venue)
      .then(list => { if (active) setRaces(list); })
      .catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [selected]);

  const choose = useCallback((m: JraMeeting) => {
    setError("");
    setRaces(null);
    setSelected({ ...m });
  }, []);

  const retry = () => {
    setError("");
    if (selected) choose(selected);
    else setAttempt(n => n + 1);
  };

  return (
    <div className="card fade-in">
      <div className="card-header">
        <div className="card-title">🛰️ JRA 自動取り込み予想</div>
      </div>
      <p className="fs-sm text-secondary mb-8">レースを押すと、JRA公式の出馬表を取り込んで予想します。</p>

      {error && (
        <div className="alert alert-warning" role="alert">
          ⚠️ {error}
          <button type="button" className="btn btn-secondary btn-sm ml-8" onClick={retry}>再試行</button>
        </div>
      )}
      {!meetings && !error && <div className="text-muted fs-sm">開催を確認しています…</div>}

      {meetings && (
        <>
          <div className="flex gap-8 mb-8" style={{ flexWrap: "wrap" }} role="group" aria-label="開催">
            {meetings.map(m => {
              const on = selected?.date === m.date && selected.venue === m.venue;
              return (
                <button key={m.date + m.venue} type="button" aria-pressed={on} disabled={busy}
                  className={`btn ${on ? "btn-primary" : "btn-secondary"}`} onClick={() => choose(m)}>
                  {dateLabel(m.date)} {m.venue}
                </button>
              );
            })}
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="jra-condition">馬場状態（出馬表に載らないため選択）</label>
            <select id="jra-condition" className="form-select w-auto" value={condition}
              onChange={e => setCondition(e.target.value as Race["condition"])}>
              {CONDITIONS.map(c => <option key={c}>{c}</option>)}
            </select>
          </div>
        </>
      )}

      {selected && !races && !error && <div className="text-muted fs-sm">レース一覧を読み込んでいます…</div>}
      {selected && races && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "8px" }}>
          {races.map(r => (
            <button key={r.raceNumber} type="button" className="btn btn-secondary" disabled={busy}
              style={{ display: "block", textAlign: "left", minHeight: "56px" }}
              onClick={() => onPredict(selected.date, selected.venue, r.raceNumber, condition)}>
              <span className="fw-700">{r.raceNumber}R {r.startTime}</span>
              <span className="fs-xs text-secondary ellipsis" style={{ display: "block" }}>{r.name || "予想する"}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
