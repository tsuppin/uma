"use client";
import { useCallback, useEffect, useState } from "react";
import { Race } from "../types";
import { Meeting, RaceSummary, todayJst } from "../lib/cardTypes";
import { getMeetings, getRaces, Org } from "../lib/cardClient";

const CONDITIONS: Race["condition"][] = ["良", "稍重", "重", "不良"];
const GROUPS: { org: Org; title: string }[] = [{ org: "jra", title: "JRA" }, { org: "nar", title: "地方（本日分）" }];
const WEEK = "日月火水木金土";

function dateLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${WEEK[new Date(y, m - 1, d).getDay()]})`;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Loaded = { meetings?: Meeting[]; error?: string };

/** 開催とレースを選ぶだけで、出馬表の取り込みから予想まで行う */
export default function AutoPredictPanel({ busy, onPredict }: {
  busy: boolean;
  onPredict: (date: string, venue: string, raceNumber: number, condition: Race["condition"]) => void;
}) {
  const [groups, setGroups] = useState<Partial<Record<Org, Loaded>>>({});
  const [selected, setSelected] = useState<Meeting | null>(null);
  const [races, setRaces] = useState<RaceSummary[] | null>(null);
  const [condition, setCondition] = useState<Race["condition"]>("良");
  const [error, setError] = useState("");

  const load = useCallback((org: Org) => getMeetings(org)
    .then((meetings): Loaded => ({ meetings }), (e): Loaded => ({ error: message(e) }))
    .then(result => {
      setGroups(g => ({ ...g, [org]: result }));
      // 先に読めた方の、今日以降で最初の開催を選んでおく
      const first = result.meetings?.find(m => m.date >= todayJst());
      if (first) setSelected(s => s ?? first);
    }), []);

  useEffect(() => { GROUPS.forEach(g => { void load(g.org); }); }, [load]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    getRaces(selected.date, selected.venue)
      .then(list => { if (active) setRaces(list); })
      .catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [selected]);

  const choose = (m: Meeting) => {
    setError("");
    setRaces(null);
    setSelected({ ...m });
  };

  const retry = (org: Org) => {
    setGroups(g => ({ ...g, [org]: undefined }));
    void load(org);
  };

  return (
    <div className="card fade-in">
      <div className="card-header">
        <div className="card-title">🛰️ 自動取り込み予想</div>
      </div>
      <p className="fs-sm text-secondary mb-8">レースを押すと、公式の出馬表を取り込んで予想します。</p>

      {GROUPS.map(({ org, title }) => {
        const group = groups[org];
        return (
          <div key={org} className="form-group" role="group" aria-label={title}>
            <div className="form-label">{title}</div>
            {!group && <div className="text-muted fs-sm">開催を確認しています…</div>}
            {group?.error && (
              <div className="alert alert-warning" role="alert">
                ⚠️ {group.error}
                <button type="button" className="btn btn-secondary btn-sm ml-8" onClick={() => retry(org)}>再試行</button>
              </div>
            )}
            {group?.meetings?.length === 0 && <div className="text-muted fs-sm">本日の開催はありません</div>}
            <div className="flex gap-8" style={{ flexWrap: "wrap" }}>
              {group?.meetings?.map(m => {
                const on = selected?.date === m.date && selected.venue === m.venue;
                return (
                  <button key={m.date + m.venue} type="button" aria-pressed={on} disabled={busy}
                    className={`btn ${on ? "btn-primary" : "btn-secondary"}`} onClick={() => choose(m)}>
                    {org === "jra" ? `${dateLabel(m.date)} ${m.venue}` : m.venue}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {selected && (
        <div className="form-group">
          <label className="form-label" htmlFor="auto-condition">馬場状態（公式データにない場合に使用）</label>
          <select id="auto-condition" className="form-select w-auto" value={condition}
            onChange={e => setCondition(e.target.value as Race["condition"])}>
            {CONDITIONS.map(c => <option key={c}>{c}</option>)}
          </select>
        </div>
      )}

      {error && selected && (
        <div className="alert alert-warning" role="alert">
          ⚠️ {error}
          <button type="button" className="btn btn-secondary btn-sm ml-8" onClick={() => choose(selected)}>再試行</button>
        </div>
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
