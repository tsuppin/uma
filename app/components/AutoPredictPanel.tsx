"use client";
import { useCallback, useEffect, useState } from "react";
import { Race } from "../types";
import { Meeting, RaceCard, RaceSummary } from "../lib/cardTypes";
import JraAutoCheck from "./JraAutoCheck";
import { cardFromJraText, getCard, getMeetings, getRaces } from "../lib/cardClient";

const CONDITIONS: Race["condition"][] = ["良", "稍重", "重", "不良"];
const JRA_URL = "https://www.jra.go.jp/keiba/";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function readJraClipboard(): Promise<RaceCard> {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    throw new Error("クリップボードを読み取れませんでした。ブラウザの許可を確認するか、下の「貼り付けで登録」を使ってください。");
  }
  return cardFromJraText(text);
}

/** 出馬表の取り込みから予想までを1タップで行う（地方は自動取得、JRAはコピーした出馬表） */
export default function AutoPredictPanel({ busy, onPredict }: {
  busy: boolean;
  onPredict: (load: () => Promise<RaceCard>, condition?: Race["condition"]) => void;
}) {
  const [meetings, setMeetings] = useState<Meeting[] | null>(null);
  const [meetingError, setMeetingError] = useState("");
  const [selected, setSelected] = useState<Meeting | null>(null);
  const [races, setRaces] = useState<RaceSummary[] | null>(null);
  const [raceError, setRaceError] = useState("");
  const [condition, setCondition] = useState<Race["condition"]>("良");

  const load = useCallback(() => getMeetings()
    .then(list => { setMeetings(list); setSelected(s => s ?? list[0] ?? null); })
    .catch(e => setMeetingError(message(e))), []);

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
    <>
      <div className="card fade-in">
        <div className="card-header"><div className="card-title">🏇 JRAのレースを予想</div></div>
        <p className="fs-sm text-secondary mb-8">
          自動取得は確認中です。いまは、開いた出馬表をコピーして予想します。
        </p>
        <ol className="fs-sm mb-8" style={{ paddingLeft: "1.4em", lineHeight: 1.9 }}>
          <li>出馬表を開いて、レースを選ぶ</li>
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
          <a className="btn btn-secondary" href={JRA_URL} target="_blank" rel="noreferrer">① JRAの出馬表を開く ↗</a>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onPredict(readJraClipboard, condition)}>
            ② 📋 貼り付けて予想
          </button>
        </div>
        <JraAutoCheck />
      </div>

      <div className="card fade-in">
        <div className="card-header"><div className="card-title">🛰️ 地方競馬を自動で予想（本日分）</div></div>
        <p className="fs-sm text-secondary mb-8">レースを押すと、公式の出馬表を取り込んで予想します。</p>
        {!meetings && !meetingError && <div className="text-muted fs-sm">開催を確認しています…</div>}
        {meetingError && (
          <div className="alert alert-warning" role="alert">
            ⚠️ {meetingError}
            <button type="button" className="btn btn-secondary btn-sm ml-8"
              onClick={() => { setMeetingError(""); void load(); }}>再試行</button>
          </div>
        )}
        {meetings?.length === 0 && <div className="text-muted fs-sm">本日の開催はありません</div>}
        <div className="flex gap-8 mb-8" style={{ flexWrap: "wrap" }} role="group" aria-label="地方の開催">
          {meetings?.map(m => (
            <button key={m.venue} type="button" aria-pressed={selected?.venue === m.venue} disabled={busy}
              className={`btn ${selected?.venue === m.venue ? "btn-primary" : "btn-secondary"}`} onClick={() => choose(m)}>
              {m.venue}
            </button>
          ))}
        </div>
        {raceError && selected && (
          <div className="alert alert-warning" role="alert">
            ⚠️ {raceError}
            <button type="button" className="btn btn-secondary btn-sm ml-8" onClick={() => choose(selected)}>再試行</button>
          </div>
        )}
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
      </div>
    </>
  );
}
