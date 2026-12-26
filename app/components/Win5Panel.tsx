"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState } from "../types";
import { getWin5Days } from "../lib/cardClient";
import { Win5Day } from "../lib/cardTypes";
import { dateLabel, message, Retry } from "./AutoPredictPanel";
import { sortPredictions } from "../lib/engine";
import { predictRace } from "../lib/predict";

type OnLoad = (day: Win5Day) => Promise<{ raceIds: string[]; problems: string[] }>;

/** 発売締切（最初のレースの5分前）を過ぎていないか */
function isOpen(day: Win5Day): boolean {
  const first = day.races[0]?.startTime;
  return !!first && Date.now() < Date.parse(`${day.date}T${first}:00+09:00`) - 5 * 60 * 1000;
}

/** 対象5レースを自動で見つけ、ボタン1つで出馬表の取り込みから予想まで行う */
function Win5Auto({ busy, onRun }: { busy: boolean; onRun: (day: Win5Day) => void }) {
  const [days, setDays] = useState<Win5Day[] | null>(null);
  const [error, setError] = useState("");
  const [date, setDate] = useState("");

  const load = useCallback(() => getWin5Days()
    .then(list => {
      setDays(list);
      setDate((list.find(isOpen) ?? list.findLast(d => d.races.length > 0) ?? list[0])?.date ?? "");
    })
    .catch(e => setError(message(e))), []);

  useEffect(() => { void load(); }, [load]);

  const retry = () => { setError(""); setDays(null); void load(); };
  const day = days?.find(d => d.date === date);

  return (
    <section className="card" aria-label="WIN5対象レースの自動取得">
      <div className="card-header"><div className="card-title">🏇 WIN5対象レース（自動取得）</div></div>
      {!days && !error && <div className="text-muted fs-sm">対象レースを確認しています…</div>}
      {error && <Retry text={error} onRetry={retry} />}
      {days?.length === 0 && <div className="text-muted fs-sm">公開中の開催はありません</div>}
      <div className="flex gap-8 mb-8" style={{ flexWrap: "wrap" }}>
        {days?.map(d => (
          <button key={d.date} type="button" aria-pressed={d.date === date} disabled={busy}
            className={`btn ${d.date === date ? "btn-primary" : "btn-secondary"}`} onClick={() => setDate(d.date)}>
            {dateLabel(d.date)}
          </button>
        ))}
      </div>
      {day?.error && <Retry text={day.error} onRetry={retry} />}
      {day && day.races.length > 0 && (
        <>
          <ol className="fs-sm mb-8" style={{ paddingLeft: "1.6em", lineHeight: 1.9 }}>
            {day.races.map(r => (
              <li key={r.venue + r.raceNumber}><span className="fw-700">{r.venue}{r.raceNumber}R</span> {r.startTime} {r.name}</li>
            ))}
          </ol>
          {!isOpen(day) && <div className="fs-xs text-muted mb-8">この日のWIN5は発売が締め切られています</div>}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onRun(day)}>
            🛰️ 5レースの出馬表を取り込んで予想
          </button>
        </>
      )}
    </section>
  );
}

export default function Win5Panel({ state, busy, onLoad }: { state: AppState; busy: boolean; onLoad: OnLoad }) {
  const [selectedRaceIds, setSelectedRaceIds] = useState<string[]>([]);
  const [analyzed, setAnalyzed] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const availableRaces = state.races.filter(r => !r.result);

  const toggleRace = (id: string) => {
    setAnalyzed(false);
    setSelectedRaceIds(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id);
      if (prev.length >= 5) { alert("WIN5は最大5レースです"); return prev; }
      return [...prev, id];
    });
  };

  const handleAuto = async (day: Win5Day) => {
    setProblems([]);
    const { raceIds, problems } = await onLoad(day);
    setSelectedRaceIds(raceIds);
    setProblems(problems);
    setAnalyzed(true);
  };

  const win5Picks = useMemo(() => {
    if (!analyzed) return [];
    return selectedRaceIds.map(id => {
      const race = state.races.find(r => r.id === id);
      if (!race) return { raceId: id, picks: [] };
      const preds = race.predictions || predictRace(race, state.learningPatches, state.masterData);
      const sorted = sortPredictions(preds);
      return { raceId: id, picks: sorted.slice(0, 3).map(p => p.horseNumber) };
    });
  }, [analyzed, selectedRaceIds, state]);

  // 全組み合わせ数
  const totalCombinations = win5Picks.length === 5 ? win5Picks.reduce((acc, p) => acc * p.picks.length, 1) : 0;

  return (
    <div className="fade-in">
      <div className="section-header">
        <h2 className="section-title">🎯 WIN5予想</h2>
        {selectedRaceIds.length > 0 && (
          <button type="button" className="btn btn-primary" onClick={() => setAnalyzed(true)}>🛰️ AI解析実行</button>
        )}
      </div>

      <div className="alert alert-info">
        💡 対象の5レースを自動で取得し、各レースの上位3頭を推奨します。登録済みのレースから手動で選ぶこともできます。
      </div>

      <Win5Auto busy={busy} onRun={day => void handleAuto(day)} />

      {problems.length > 0 && (
        <div className="alert alert-warning" role="alert" style={{ display: "block" }}>
          ⚠️ 取り込めなかったレースがあります
          {problems.map(p => <div key={p} className="fs-sm">{p}</div>)}
        </div>
      )}

      {win5Picks.length === 5 && (
        <div className="card">
          <div className="card-header">
            <div className="card-title">🎯 WIN5推奨買い目</div>
            <div className="fs-sm text-muted">
              合計 {totalCombinations} 点 / {totalCombinations * 100}円
            </div>
          </div>
          <div className="flex flex-col gap-12">
            {win5Picks.map((pick, i) => {
              const race = state.races.find(r => r.id === pick.raceId);
              if (!race) return null;
              const preds = race.predictions || predictRace(race, state.learningPatches, state.masterData);
              const sorted = sortPredictions(preds);
              return (
                <div key={pick.raceId} className="bg-surface rounded-8 p-14 border">
                  <div className="fw-700 mb-10 fs-md">
                    レース{i + 1}: {race.venue} {race.raceNumber}R {race.raceName}
                  </div>
                  {pick.picks.length === 0 && <div className="fs-sm text-muted">⏳ オッズ待ち（発表後に解析し直してください）</div>}
                  <div className="flex gap-8 flex-wrap">
                    {pick.picks.map((num, j) => {
                      const pred = sorted.find(p => p.horseNumber === num);
                      const horse = race.horses.find(h => h.number === num);
                      const isFavorite = j === 0;
                      return (
                        <div key={num} className={`p-8-12 border rounded-8 text-center min-w-80 ${isFavorite ? "border-gold bg-gold-20" : "bg-elevated"}`}>
                          <div className={`fw-900 fs-lg ${isFavorite ? "text-gold" : "text-primary"}`}>{num}番</div>
                          <div className="fs-xs text-secondary ellipsis max-w-80">{horse?.name}</div>
                          <div className="fs-xs text-muted">{pred?.prob !== undefined ? `3着内 ${pred.potential}%` : `EV: ${pred?.potential}`}</div>
                          {isFavorite && <div className="fs-xs text-gold fw-700">◎本命</div>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="alert alert-warning mt-16">
            ⚠️ WIN5は全5レース的中が必要です。1番人気パージロジック適用済み。合成オッズを必ず確認してください。
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <div className="card-title">登録済みから手動で選択（{selectedRaceIds.length}/5）</div>
        </div>
        {availableRaces.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">📋</div>
            <div className="empty-state-title">未確定レースがありません</div>
          </div>
        ) : (
          <div className="flex flex-col gap-8">
            {availableRaces.map((race) => {
              const isSelected = selectedRaceIds.includes(race.id);
              const order = selectedRaceIds.indexOf(race.id) + 1;
              return (
                <button
                  type="button"
                  key={race.id}
                  onClick={() => toggleRace(race.id)}
                  style={{ color: "inherit" }}
                  className={`flex items-center gap-12 p-12-16 border rounded-8 pointer text-left transition-all ${isSelected ? "bg-gold-muted border-gold" : "bg-surface"}`}
                  aria-pressed={isSelected}
                  aria-label={`${race.venue} ${race.raceNumber}R 選択`}
                >
                  <div className={`rounded-circle flex items-center justify-center fw-900 fs-sm w-24 h-24 border ${isSelected ? "text-gold border-gold bg-gold-20" : "text-transparent"}`}>
                    {isSelected ? order : ""}
                  </div>
                  <div className="flex-1">
                    <div className="fw-600">
                      {race.date} {race.venue} {race.raceNumber}R {race.raceName}
                    </div>
                    <div className="fs-xs text-muted">
                      {race.surface} {race.distance}m / {race.condition} / {race.headCount}頭
                    </div>
                  </div>
                  {isSelected && <span className="tag tag-gold">レース{order}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
