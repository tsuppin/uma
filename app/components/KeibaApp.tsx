"use client";
import { useState, useEffect, useCallback } from "react";
import { AppState, Race, RaceResult } from "../types";
import {
  loadStateFromServer,
  addRace,
  updateRace,
  addResult,
  addLearningPatch,
  deleteRace,
  defaultState
} from "../lib/storage";
import { calculateTsuchiyaScore, generateFormation, generateLearningPatch, generateAILearningPatch, sortPredictions } from "../lib/engine";
import { canRefresh, getCard, mergeCard, newRaceFromCard } from "../lib/jraClient";
import type { JraCard } from "../lib/jraCard";
import JraAutoPanel from "./JraAutoPanel";
import RaceForm from "./RaceForm";
import RaceCard from "./RaceCard";
import PredictionView from "./PredictionView";
import ResultInput from "./ResultInput";
import LearningPanel from "./LearningPanel";
import Win5Panel from "./Win5Panel";
import StatsPanel from "./StatsPanel";
import BacktestPanel from "./BacktestPanel";

type View = "dashboard" | "new_race" | "prediction" | "result" | "learning" | "win5" | "stats" | "backtest";

export default function KeibaApp() {
  const [state, setState] = useState<AppState>(defaultState);
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [view, setView] = useState<View>("dashboard");
  const [selectedRaceId, setSelectedRaceId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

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
    const predictions = race.horses.map(h =>
      calculateTsuchiyaScore(h, race, withRace.learningPatches, withRace.masterData)
    );
    const sorted = sortPredictions(predictions);
    const formation = generateFormation(sorted, 'trifecta', race);
    return updateRace(withRace, { ...race, predictions: sorted, formation } as Race & { formation: unknown });
  };

  const describeCard = (card: JraCard) => {
    const notes: string[] = [];
    if (card.scratched.length > 0) notes.push(`取消・除外: ${card.scratched.join("、")}`);
    const noOdds = card.horses.filter(h => !h.odds).length;
    if (noOdds > 0) notes.push(noOdds === card.horses.length ? "オッズは未発表です" : `${noOdds}頭のオッズがありません`);
    return [`✅ JRA公式の出馬表を取り込みました（${card.horses.length}頭）`, ...notes].join(" / ");
  };

  // 予想ボタン: JRAのレースは最新の出馬表を取り込んでから予想する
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

  // レースを選ぶだけで、取り込み → 登録 → 予想まで行う
  const handleAutoPredict = async (date: string, venue: string, raceNumber: number, condition: Race["condition"]) => {
    const existing = state.races.find(r => r.date === date && r.venue === venue && r.raceNumber === raceNumber);
    if (existing?.result) {
      setSelectedRaceId(existing.id);
      setView("prediction");
      return;
    }
    setIsProcessing(true);
    setNotice(null);
    try {
      const card = await getCard(date, venue, raceNumber);
      const race = existing ? { ...mergeCard(existing, card), condition } : newRaceFromCard(card, condition);
      setState(predictAndSave(state, race));
      setNotice(describeCard(card));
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

      let newState = addResult(state, result);
      if (patch) {
        newState = addLearningPatch(newState, patch);
      }

      // ==========================================
      // タグ別バックテスト集計（NEW）
      // 1着馬のタグを「win」、3着以内ならtop3としてカウント
      // ==========================================
      const topHorseNums = result.result.filter(r => r.rank <= 3).map(r => r.horseNumber);
      const winHorseNum = result.result.find(r => r.rank === 1)?.horseNumber;
      // スコア1位（◎本命）の予測を取得
      const sortedPreds = [...predictions].sort((a, b) => b.potential - a.potential);
      const topPred = sortedPreds[0];
      const topPredTags = topPred?.tags || topPred?.aptitudeTags || [];

      if (topPredTags.length > 0) {
        const isTop3 = topHorseNums.includes(topPred.horseNumber);
        const isWin = topPred.horseNumber === winHorseNum;
        const raceVenue = race.venue || race.trackName || "不明";

        const prevTagStats: import("../types").TagStats[] = newState.tagStats || [];
        const updatedTagStats = [...prevTagStats];

        for (const tag of topPredTags) {
          // 同じタグでも競馬場別に別エントリとして集計
          const existing = updatedTagStats.find(t => t.tag === tag && t.venue === raceVenue);
          if (existing) {
            existing.fired += 1;
            if (isWin) existing.win += 1;
            if (isTop3) existing.top3 += 1;
            existing.hitRate = existing.top3 / existing.fired;
            existing.winRate = existing.win / existing.fired;
          } else {
            updatedTagStats.push({
              tag,
              venue: raceVenue,
              fired: 1,
              win: isWin ? 1 : 0,
              top3: isTop3 ? 1 : 0,
              hitRate: isTop3 ? 1 : 0,
              winRate: isWin ? 1 : 0,
            });
          }
        }

        newState = { ...newState, tagStats: updatedTagStats };
      }

      setState(newState);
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
              <div className="text-muted fs-sm">出馬表の取り込み・解析・学習処理を実行しています</div>
            </div>
          </div>
        )}

        {view === "dashboard" && (
          <Dashboard state={state} onSelectRace={(id) => { setNotice(null); setSelectedRaceId(id); setView("prediction"); }} onNewRace={() => setView("new_race")} onDeleteRace={handleDeleteRace} />
        )}
        {view === "new_race" && (
          <>
          <JraAutoPanel busy={isProcessing} onPredict={handleAutoPredict} />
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
          <Win5Panel state={state} />
        )}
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

function Dashboard({ state, onSelectRace, onNewRace, onDeleteRace }: { state: AppState; onSelectRace: (id: string) => void; onNewRace: () => void; onDeleteRace: (id: string) => void }) {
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
          <div className="empty-state-desc">JRAはレースを選ぶだけで、出馬表を取り込んで予想できます</div>
          <button className="btn btn-primary" onClick={onNewRace}>🏇 最初のレースを予想する</button>
        </div>
      )}
    </div>
  );
}
