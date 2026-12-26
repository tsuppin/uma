"use client";
import { useState } from "react";
import type { CheckReport } from "../lib/netkeibaCheck";

/** 確認版: JRAの出馬表をnetkeibaから自動取得できるか、1レースだけ試す */
export default function JraAutoCheck() {
  const [report, setReport] = useState<CheckReport | null>(null);
  const [state, setState] = useState<"idle" | "running" | "error">("idle");
  const [copied, setCopied] = useState(false);

  const run = async () => {
    setState("running");
    setReport(null);
    setCopied(false);
    try {
      const res = await fetch("/api/netkeiba/check", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setReport(await res.json());
      setState("idle");
    } catch {
      setState("error");
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 1));
      setCopied(true);
    } catch {
      alert("コピーできませんでした。画面のスクリーンショットを送ってください。");
    }
  };

  return (
    <div className="mt-16">
      <button type="button" className="btn btn-secondary" disabled={state === "running"} onClick={run}>
        🧪 {state === "running" ? "確認しています…" : "自動取得を1レース試す（確認版）"}
      </button>
      {state === "error" && <div className="alert alert-warning mt-8" role="alert">⚠️ 確認できませんでした。もう一度お試しください。</div>}
      {report && (
        <div className={`alert ${report.ok ? "alert-success" : "alert-warning"} mt-8`} role="status" style={{ display: "block" }}>
          <strong>{report.ok ? "✅ 自動取得できました" : "⚠️ 自動取得できませんでした"}</strong>
          {report.steps.map(s => (
            <div key={s.name} className="fs-sm" style={{ overflowWrap: "anywhere" }}>
              {s.ok ? "○" : "×"} {s.name}（HTTP {s.status || "接続不可"}）{s.note.slice(0, 60)}
            </div>
          ))}
          {report.race && <div className="fs-sm">{report.race.name} {report.race.horses.slice(0, 3).join("、")}{report.race.horses.length > 3 ? " ほか" : ""}</div>}
          <button type="button" className="btn btn-primary btn-sm mt-8" onClick={copy}>{copied ? "✅ コピーしました" : "📋 結果をコピー"}</button>
        </div>
      )}
    </div>
  );
}
