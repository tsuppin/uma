"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import { AppState, Race, RaceResult } from "../types";
import {
  loadStateFromServer,
  addRace,
  updateRace,
  addResult,
  deleteRace,
  defaultState,
  saveState
} from "../lib/storage";
import { generateAILearningPatch } from "../lib/engine";
import { generateFormation } from "../lib/formation";
import { predictRace } from "../lib/predict";
import { registerResult } from "../lib/settle";
import { win5Tickets } from "../lib/win5Tickets";
import { canRefresh, describeCard, getCard, mergeCard, newRaceFromCard } from "../lib/cardClient";
import type { RaceCard as FetchedCard, Win5Day } from "../lib/cardTypes";
import { AutoResultStatus, isDue, useAutoResults } from "./useAutoResults";
import AutoPredictPanel from "./AutoPredictPanel";
import RaceForm from "./RaceForm";
import RaceCard from "./RaceCard";
import PredictionView from "./PredictionView";
import ResultInput from "./ResultInput";
import LearningPanel from "./LearningPanel";
import Win5Panel from "./Win5Panel";
import ResultsPanel from "./ResultsPanel";
import StatsPanel from "./StatsPanel";
import BacktestPanel from "./BacktestPanel";

type View = "dashboard" | "new_race" | "prediction" | "result" | "learning" | "win5" | "stats" | "backtest" | "results";

export default function KeibaApp() {
  const [state, setState] = useState<AppState>(defaultState);
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [view, setView] = useState<View>("dashboard");
  const [selectedRaceId, setSelectedRaceId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  // サーバーからデータを読み込む
  useEffect(() => {
    loadStateFromServer()
      .then((loaded) => {
        setState(loaded);
        setIsLoaded(true);
      })
      .catch(() => {
        setLoadError("サーバーへの接続に失敗しました。Next.js が起動しているか確認してください。");
        setState(defaultState);
        setIsLoaded(true);
      });
  }, []);

  // storage-save-error イベントをリッスン
  const handleStorageError = useCallback((e: Event) => {
    const reason = (e as CustomEvent).detail?.reason;
    if (reason === 'local_error') {
      setSaveError('⚠️ ブラウザの保存領域（LocalStorage）への保存に失敗しました。容量制限などに達している可能性があります。');
    } else {
      setSaveError('⚠️ データの保存に失敗しました。');
    }
    // 5秒後に自動消去
    setTimeout(() => setSaveError(null), 5000);
  }, []);

  useEffect(() => {
    window.addEventListener('storage-save-error', handleStorageError);
    return () => window.removeEventListener('storage-save-error', handleStorageError);
  }, [handleStorageError]);

  // 結果の自動取得。届いた時点の最新の状態に登録する
  const latest = useRef(state);
  useEffect(() => { latest.current = state; }, [state]);
  const auto = useAutoResults(state, isLoaded && !loadError, isProcessing, (race, result, patch) => {
    latest.current = registerResult(latest.current, race, result, patch);
    setState(latest.current);
  });

  // ロード中
  if (!isLoaded) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        gap: '16px',
        color: 'var(--text-muted, #aaa)',
        background: 'var(--bg, #0f1117)',
      }}>
        <div style={{ fontSize: '48px' }}>🛰️</div>
        <div style={{ fontSize: '18px', fontWeight: 600 }}>土屋プロトコル 起動中...</div>
        <div style={{ fontSize: '13px' }}>サーバーからデータを読み込んでいます</div>
        {loadError && (
          <div style={{ color: '#ef4444', fontSize: '13px', maxWidth: '380px', textAlign: 'center', marginTop: '8px' }}>
            {loadError}
          </div>
        )}
      </div>
    );
  }

  const selectedRace = state.races.find(r => r.id === selectedRaceId) || null;

  const handleNewRace = (race: Race) => {
    setNotice(null);
    const newState = addRace(state, race);
    setState(newState);
    setSelectedRaceId(race.id);
    setView("prediction");
  };

  const handleNewResult = (race: Race, result: RaceResult) => {
    const stateWithRace = addRace(state, race);
    const newState = addResult(stateWithRace, result);
    setState(newState);
    setView("dashboard");
    alert("競走成績をMasterDataへ保存・蓄積しました！");
  };

  // 予想を計算して保存する。未登録のレースは登録も行う
  const predictAndSave = (base: AppState, race: Race): AppState => {
    const withRace = base.races.some(r => r.id === race.id) ? base : addRace(base, race);
    const sorted = predictRace(race, withRace.learningPatches, withRace.masterData);
    // JRAはオッズが出るまで予想できない（画面に「オッズ待ち」と出す）
    if (sorted.length === 0) return updateRace(withRace, { ...race, predictions: undefined, formation: undefined } as Race);
    const formation = generateFormation(sorted, 'trifecta', race);
    return updateRace(withRace, { ...race, predictions: sorted, formation } as Race & { formation: unknown });
  };

  // 予想ボタン: 取り込めるレースは最新の出馬表を取り込んでから予想する
  const handleRunPrediction = async (race: Race) => {
    setIsProcessing(true);
    setNotice(null);
    let target = race;
    if (canRefresh(race)) {
      try {
        const card = await getCard(race.date, race.venue, race.raceNumber);
        target = mergeCard(race, card);
        setNotice(describeCard(card));
      } catch (e) {
        setNotice(`⚠️ ${e instanceof Error ? e.message : e} 登録済みの出馬表で予想しました。`);
      }
    }
    try {
      setState(predictAndSave(state, target));
    } catch (error) {
      console.error("Prediction error:", error);
      setNotice(null);
      alert("予想処理中にエラーが発生しました: " + (error instanceof Error ? error.message : error));
    } finally {
      setIsProcessing(false);
    }
  };

  // 出馬表を登録（登録済みなら更新）して予想する。結果まで登録済みのレースは変更しない
  const applyCard = (base: AppState, card: FetchedCard, condition?: Race["condition"]): { state: AppState; race: Race } => {
    const existing = base.races.find(r => r.date === card.date && r.venue === card.venue && r.raceNumber === card.raceNumber);
    if (existing?.result) return { state: base, race: existing };
    const race = existing
      ? { ...mergeCard(existing, card), condition: card.condition ?? condition ?? existing.condition }
      : newRaceFromCard(card, condition ?? "良");
    return { state: predictAndSave(base, race), race };
  };

  // WIN5対象の5レースを順に取り込んで予想する。取り込めないレースがあっても残りは続ける
  const handleWin5 = async (day: Win5Day): Promise<{ raceIds: string[]; problems: string[] }> => {
    setIsProcessing(true);
    let next = state;
    const raceIds: string[] = [];
    const problems: string[] = [];
    try {
      for (const [i, r] of day.races.entries()) {
        const label = `${r.venue}${r.raceNumber}R`;
        setProgress(`WIN5 ${i + 1}/${day.races.length} ${label} を取り込んでいます`);
        const saved = next.races.find(x => x.date === day.date && x.venue === r.venue && x.raceNumber === r.raceNumber);
        if (saved?.result) { raceIds.push(saved.id); continue; }
        try {
          const card = await getCard(day.date, r.venue, r.raceNumber);
          const done = applyCard(next, { ...card, isWin5: true });
          next = done.state;
          raceIds.push(done.race.id);
        } catch (e) {
          console.error("WIN5 error:", label, e);
          if (saved) raceIds.push(saved.id);
          problems.push(`${label}: ${e instanceof Error ? e.message : e}${saved ? "（登録済みの出馬表を使いました）" : ""}`);
        }
      }
      // 締切前に出した買い目だけを残す（発走後に出し直した買い目で的中を判定しないため）
      const first = day.races[0]?.startTime;
      const open = first && Date.now() < Date.parse(`${day.date}T${first}:00+09:00`) - 5 * 60 * 1000;
      const races = raceIds.flatMap(id => next.races.find(r => r.id === id) ?? []);
      const tickets = open && races.length === 5 ? win5Tickets(races) : [];
      if (tickets.length > 0) {
        next = { ...next, win5Bets: [...(next.win5Bets ?? []).filter(b => b.date !== day.date), { date: day.date, raceIds, tickets }] };
        saveState(next);
      }
      setState(next);
      return { raceIds, problems };
    } finally {
      setProgress(null);
      setIsProcessing(false);
    }
  };

  // 取り込み → 登録（登録済みなら更新） → 予想 までまとめて行う
  const handleAutoPredict = async (load: () => Promise<FetchedCard>, condition?: Race["condition"]) => {
    setIsProcessing(true);
    setNotice(null);
    try {
      const card = await load();
      const { state: next, race } = applyCard(state, card, condition);
      setState(next);
      setNotice(race.result ? "このレースは結果まで登録済みのため、出馬表は更新していません。" : describeCard(card));
      setSelectedRaceId(race.id);
      setView("prediction");
    } catch (error) {
      console.error("Auto prediction error:", error);
      alert(error instanceof Error ? error.message : String(error));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAddResult = async (result: RaceResult, raceId: string) => {
    const race = state.races.find(r => r.id === raceId);
    const predictions = race?.predictions;
    if (!race || !predictions) return;
    setIsProcessing(true);

    try {
      // APIを通じてAIによる自動学習・反省を実行
      const patch = await generateAILearningPatch(race, predictions, result);

      setState(registerResult(state, race, result, patch));
    } catch (e) {
      console.error("AI Reflection failed:", e);
      // AI反省に失敗した場合は結果の登録だけ行う
      setState(addResult(state, result));
    } finally {
      setIsProcessing(false);
      setView("dashboard");
    }
  };

  const handleDeleteRace = (id: string) => {
    if (confirm("本当にこのレースを削除しますか？")) {
      setState(deleteRace(state, id));
      if (selectedRaceId === id) setSelectedRaceId(null);
    }
  };

  const stats = state.stats;

  return (
    <div className="app-shell">
      {/* 保存エラートースト */}
      {saveError && (
        <div style={{
          position: 'fixed',
          top: '16px',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 9999,
          background: '#7c2d12',
          border: '1px solid #dc2626',
          color: '#fef2f2',
          padding: '12px 20px',
          borderRadius: '10px',
          fontSize: '13px',
          maxWidth: '90vw',
          boxShadow: '0 4px 24px rgba(0,0,0,0.5)',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          lineHeight: '1.5',
        }}>
          <span style={{ flex: 1 }}>{saveError}</span>
          <button
            onClick={() => setSaveError(null)}
            style={{ background: 'none', border: 'none', color: '#fca5a5', cursor: 'pointer', fontSize: '18px', lineHeight: 1, flexShrink: 0 }}
          >✕</button>
        </div>
      )}

      {/* Header */}
      <header className="header">
        <div className="header-logo">🛰️ 土屋プロトコル</div>
        <div className="header-version">{state.modelVersion}</div>
        <div className="header-spacer" />
        
        <div className="header-stats">
          <div className="stat-badge">
            📊 <span>的中率:</span><span className="value">{(stats.hitRate * 100).toFixed(1)}%</span>
          </div>
          <div className="stat-badge">
            💹 <span>ROI:</span><span className="value" style={{ color: stats.roi >= 0 ? "var(--accent-green)" : "var(--accent-red)" }}>
              {(stats.roi * 100).toFixed(1)}%
            </span>
          </div>
          <div className="stat-badge">
            🏇 <span>レース数:</span><span className="value">{stats.totalRaces}</span>
          </div>
        </div>
      </header>

      {/* Sidebar */}
      <nav className="sidebar">
        <div className="nav-section">メイン</div>
        {([
          ["dashboard", "🏠", "ダッシュボード"],
          ["new_race", "🏇", "レース予想"],
          ["win5", "🎯", "WIN5予想"],
          ["results", "🏁", "レース結果"],
          ["stats", "📈", "成績・統計"],
          ["backtest", "🔬", "バックテスト分析"],
        ] as [View, string, string][]).map(([v, icon, label]) => (
          <div key={v} className={`nav-item ${view === v ? "active" : ""}`} onClick={() => setView(v)}>
            <span className="nav-icon">{icon}</span>{label}
          </div>
        ))}

        <div className="nav-section">AI学習</div>
        <div className={`nav-item ${view === "learning" ? "active" : ""}`} onClick={() => setView("learning")}>
          <span className="nav-icon">🧬</span>学習
        </div>

        {state.races.length > 0 && (
          <div className="mobile-hidden">
            <div className="nav-section">直近レース</div>
            {state.races.slice(-5).reverse().map(race => (
              <div
                key={race.id}
                className={`nav-item ${selectedRaceId === race.id ? "active" : ""}`}
                onClick={() => { setNotice(null); setSelectedRaceId(race.id); setView("prediction"); }}
              >
                <span className="nav-icon">{race.result ? "✅" : "🏇"}</span>
                <span className="fs-xs ellipsis">
                  {race.venue} {race.raceNumber}R
                </span>
              </div>
            ))}
          </div>
        )}
      </nav>

      {/* Main */}
      <main className="main-content relative">
        {isProcessing && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50 z-50 rounded-8 backdrop-blur-sm">
            <div className="bg-surface p-24 rounded-12 border text-center">
              <div className="fs-xl mb-12">⏳ 解析中...</div>
              <div className="text-muted fs-sm">{progress ?? "出馬表の取り込み・解析・学習処理を実行しています"}</div>
            </div>
          </div>
        )}

        {view === "dashboard" && (
          <Dashboard state={state} auto={auto.status} onFetchResults={() => void auto.run(true)} onSelectRace={(id) => { setNotice(null); setSelectedRaceId(id); setView("prediction"); }} onNewRace={() => setView("new_race")} onDeleteRace={handleDeleteRace} />
        )}
        {view === "new_race" && (
          <>
          <AutoPredictPanel busy={isProcessing} onPredict={handleAutoPredict} />
          <RaceForm onSubmit={handleNewRace} onSubmitResult={handleNewResult} onCancel={() => setView("dashboard")} />
          </>
        )}
        {view === "prediction" && selectedRace && (
          <>
          {notice && <div className="alert alert-info" role="status">{notice}</div>}
          <PredictionView
            race={selectedRace}
            onRunPrediction={() => handleRunPrediction(selectedRace)}
            onEnterResult={() => setView("result")}
            onBack={() => setView("dashboard")}
          />
          </>
        )}
        {view === "result" && selectedRace && (
          <ResultInput
            race={selectedRace}
            onSubmit={(result) => handleAddResult(result, selectedRace.id)}
            onCancel={() => setView("prediction")}
          />
        )}
        {view === "learning" && (
          <LearningPanel state={state} onStateChange={setState} />
        )}
        {view === "win5" && (
          <Win5Panel state={state} busy={isProcessing} onLoad={handleWin5} />
        )}
        {view === "results" && <ResultsPanel />}
        {view === "stats" && (
          <StatsPanel state={state} onReset={() => {
            if (confirm("すべての成績データをリセットしますか？この操作は取り消せません。")) {
              setState({ ...state, races: [] });
            }
          }} />
        )}
        {view === "backtest" && (
          <BacktestPanel state={state} onResetStats={() => setState({ ...state, tagStats: [] })} />
        )}
        {view === "prediction" && !selectedRace && (
          <div className="empty-state">
            <div className="empty-state-icon">🏇</div>
            <div className="empty-state-title">レースを選択してください</div>
          </div>
        )}
      </main>
    </div>
  );
}

/** 結果の自動取得の状況 */
function AutoResultBar({ status, due, onRun }: { status: AutoResultStatus; due: number; onRun: () => void }) {
  const { running, registered, problems } = status;
  if (!running && due === 0 && registered.length === 0 && problems.length === 0) return null;
  const hits = registered.filter(r => r.hit).length;
  return (
    <div className={`alert ${problems.length > 0 ? "alert-warning" : "alert-info"} mb-16`} role="status" style={{ display: "block" }}>
      {registered.length > 0 && (
        <div>✅ {registered.length}レースの結果を自動登録しました（的中 {hits}）: {registered.map(r => `${r.label}${r.hit ? "🎉" : ""}`).join("、")}</div>
      )}
      {running && <div>🔄 レース結果を確認しています…</div>}
      {!running && due > 0 && (
        <div>
          ⏳ 結果待ち {due}レース（5分ごとに自動で確認します）
          <button type="button" className="btn btn-secondary btn-sm ml-8" onClick={onRun}>今すぐ確認</button>
        </div>
      )}
      {problems.map(p => <div key={p} className="fs-sm">⚠️ {p}</div>)}
    </div>
  );
}

function Dashboard({ state, auto, onFetchResults, onSelectRace, onNewRace, onDeleteRace }: { state: AppState; auto: AutoResultStatus; onFetchResults: () => void; onSelectRace: (id: string) => void; onNewRace: () => void; onDeleteRace: (id: string) => void }) {
  const { stats } = state;
  const pending = state.races.filter(r => !r.result);
  const allCompleted = state.races.filter(r => r.result);
  const completed = allCompleted.slice(-24).reverse();

  const totalC = allCompleted.length || 1;
  let winH = 0, exactaH = 0, qinH = 0, wideH = 0, trioH = 0, triH = 0;
  allCompleted.forEach(r => {
    if (r.result?.hits?.win) winH++;
    if (r.result?.hits?.exacta) exactaH++;
    if (r.result?.hits?.quinella) qinH++;
    if (r.result?.hits?.wide) wideH++;
    if (r.result?.hits?.trio || (r.result?.hitTickets && r.result.hitTickets.length > 0)) trioH++;
    if (r.result?.hits?.trifecta) triH++;
  });

  return (
    <div className="fade-in">
      <div className="section-header">
        <h1 className="section-title">🛰️ ダッシュボード</h1>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="btn btn-primary" onClick={onNewRace}>🏇 レースを予想する</button>
        </div>
      </div>

      <AutoResultBar status={auto} due={pending.filter(r => isDue(r)).length} onRun={onFetchResults} />

      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-card-value">{stats.totalRaces}</div>
          <div className="stat-card-label">総レース数</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value text-green">{stats.hitCount}</div>
          <div className="stat-card-label">的中数</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value" style={{ color: "white" }}>{((winH / totalC) * 100).toFixed(1)}%</div>
          <div className="stat-card-label">単勝</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value" style={{ color: "white" }}>{((exactaH / totalC) * 100).toFixed(1)}%</div>
          <div className="stat-card-label">馬単</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value" style={{ color: "white" }}>{((qinH / totalC) * 100).toFixed(1)}%</div>
          <div className="stat-card-label">馬連</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value" style={{ color: "white" }}>{((wideH / totalC) * 100).toFixed(1)}%</div>
          <div className="stat-card-label">ワイド</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value" style={{ color: "white" }}>{((trioH / totalC) * 100).toFixed(1)}%</div>
          <div className="stat-card-label">三連複</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value" style={{ color: "white" }}>{((triH / totalC) * 100).toFixed(1)}%</div>
          <div className="stat-card-label">三連単</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-value">{state.learningPatches.filter(p => p.active).length}</div>
          <div className="stat-card-label">有効学習パッチ</div>
        </div>
      </div>

      {pending.length > 0 && (
        <div className="card">
          <div className="card-header">
            <div className="card-title">⏳ 未予測・未確定レース</div>
          </div>
          <div className="flex flex-col gap-8">
            {pending.map(race => (
              <RaceCard key={race.id} race={race} onClick={() => onSelectRace(race.id)} onDelete={() => onDeleteRace(race.id)} />
            ))}
          </div>
        </div>
      )}

      {completed.length > 0 && (
        <div className="card">
          <div className="card-header">
            <div className="card-title">✅ 確定済みレース（直近24レース）</div>
          </div>
          <div className="flex flex-col gap-8">
            {completed.map(race => (
              <RaceCard key={race.id} race={race} onClick={() => onSelectRace(race.id)} />
            ))}
          </div>
        </div>
      )}

      {state.races.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-icon">🛰️</div>
          <div className="empty-state-title">まだレースが登録されていません</div>
          <div className="empty-state-desc">レースを選ぶだけで、出馬表を取り込んで予想できます</div>
          <button className="btn btn-primary" onClick={onNewRace}>🏇 最初のレースを予想する</button>
        </div>
      )}
    </div>
  );
}
