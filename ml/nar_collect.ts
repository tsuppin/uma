// 地方競馬の過去レースを、アプリと同じ処理で出馬表の形にして書き出す（GitHub Actions で ml/train_nar.py の前に動かす）
//   地方競馬情報サイト公式の「データダウンロード」だけを使う。各ファイルの取得は1日1回まで。
//   元データの転載は禁止されているので、作業フォルダの外やリポジトリには保存しない。
import { existsSync, readFileSync, writeFileSync, mkdirSync, createWriteStream } from "node:fs";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { buildCard, buildPastRaces, buildResult, parseCsv } from "../app/lib/narCard";
import { NAR_TRACKS } from "../app/lib/cardTypes";
import { calculateTsuchiyaScore } from "../app/lib/engine";
import type { PastRace, Race } from "../app/types";

type Row = Record<string, string>;
const [mode, work, first, last, oddsFirst] = process.argv.slice(2); // probe|full 作業フォルダ 開始月 終了月 オッズ開始月
const WAIT_MS = Number(process.env.NAR_WAIT_MS ?? 60000);
const HISTORY_MONTHS = 4; // アプリと同じ（当月と過去3か月）
mkdirSync(work, { recursive: true });

const addMonth = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const monthsFrom = (a: string, b: string) => { const out: string[] = []; for (let m = a; m <= b; m = addMonth(m, 1)) out.push(m); return out; };

let requested = false;
async function zipOf(kind: "Race" | "Odds", ym: string): Promise<Uint8Array> {
  const path = join(work, `${ym}_${kind}.zip`);
  if (existsSync(path)) return readFileSync(path);
  if (requested) await new Promise(r => setTimeout(r, WAIT_MS)); // 公式サイトに負荷をかけない
  requested = true;
  const res = await fetch(`https://www.keiba.go.jp/KeibaWeb/DataDownload/${kind}DataDownload?type=monthly&k_year=${Number(ym.slice(0, 4))}&k_month=${Number(ym.slice(5))}`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; keiba_app; personal use)" }, signal: AbortSignal.timeout(180000),
  });
  const data = new Uint8Array(await res.arrayBuffer());
  // 断られたらくり返さず、その場で止める
  if (!res.ok || data[0] !== 0x50 || data[1] !== 0x4b) throw new Error(`${ym} ${kind}: 取得できませんでした（HTTP ${res.status}、${data.length}バイト）`);
  console.log(`取得 ${ym} ${kind} ${(data.length / 1e6).toFixed(1)}MB`);
  writeFileSync(path, data);
  return data;
}

function table(zip: Uint8Array, suffix: string, keep?: string): Row[] {
  return Object.entries(unzipSync(zip, { filter: f => f.name.toLowerCase().endsWith(`${suffix}.csv`) })).flatMap(([, data]) => {
    let text = strFromU8(data);
    if (keep) { const lines = text.split("\n"); text = [lines[0], ...lines.slice(1).filter(l => l.includes(keep))].join("\n"); }
    return parseCsv(text);
  });
}

const keyOf = (r: Row) => `${r["競馬場"]}|${r["競走年月日"]}|${Number(r["レース番号"])}`;
function group(rows: Row[]): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  for (const r of rows) { const k = keyOf(r); if (map.has(k)) map.get(k)!.push(r); else map.set(k, [r]); }
  return map;
}

async function main() {
  if (mode === "probe") {
    const zip = await zipOf("Race", first);
    const info = Object.fromEntries(["racelist", "horselist", "payback"].map(s => { const t = table(zip, s); return [s, { rows: t.length, columns: Object.keys(t[0] ?? {}).length }]; }));
    writeFileSync(join(work, "probe.json"), JSON.stringify(info));
    console.log(JSON.stringify(info));
    return;
  }
  const patches = JSON.parse(readFileSync("keiba_data/app_state.json", "utf8")).learningPatches ?? [];
  const master = { horses: {}, jockeys: {}, sires: {} } as unknown as Parameters<typeof calculateTsuchiyaScore>[3];
  const out = createWriteStream(join(work, "races.jsonl"));
  const pasts = new Map<string, Record<string, PastRace[]>>();
  const count = { races: 0, noOdds: 0, noResult: 0, error: 0, ruleError: 0 };
  const errors = new Set<string>();

  for (const ym of monthsFrom(first, last)) {
    const zip = await zipOf("Race", ym);
    const racelist = table(zip, "racelist"), horselist = table(zip, "horselist"), payback = table(zip, "payback");
    pasts.set(ym, buildPastRaces(racelist, horselist));
    pasts.delete(addMonth(ym, -HISTORY_MONTHS));
    if (ym < oddsFirst) continue;
    const odds = group(table(await zipOf("Odds", ym), "odds", "単勝").filter(r => r["賭式"] === "単勝"));
    const horses = group(horselist), paid = group(payback);
    for (const row of racelist) {
      if (!NAR_TRACKS.includes(row["競馬場"])) continue;
      const key = keyOf(row), entries = horses.get(key) ?? [], win = odds.get(key) ?? [];
      try {
        const result = buildResult(row, entries, paid.get(key) ?? []);
        if (!result) { count.noResult++; continue; }
        if (!win.length) { count.noOdds++; continue; }
        const date = `${row["競走年月日"].slice(0, 4)}-${row["競走年月日"].slice(4, 6)}-${row["競走年月日"].slice(6, 8)}`;
        const find = (horse: string) => [...pasts.values()].flatMap(p => p[horse] ?? []).filter(p => p.date < date)
          .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
        const card = buildCard(row, entries, win, find);
        const race = { ...card, id: key, condition: card.condition ?? "良" } as unknown as Race;
        const rank = new Map(result.result.map(r => [r.horseNumber, r.rank]));
        let ruleFailed = false;
        const list = card.horses.map(h => {
          let rule: number | null = null, dark: number | null = null;
          try { const p = calculateTsuchiyaScore(h, race, patches, master); rule = p.potential; dark = p.darkness; } catch { ruleFailed = true; }
          return {
            number: h.number, frame: h.frame, age: h.age, sex: h.gender, jockey: h.jockey, kinryo: h.jockeyWeight, odds: h.odds ?? null, pop: h.popularity ?? null,
            res: rank.get(h.number) ?? null, rule, dark,
            past: h.pastRaces.slice(0, 3).map(p => ({ date: p.date, venue: p.venue, res: p.result, heads: p.headCount, pop: p.popularity, td: p.timeDiff, weight: p.weight, jockey: p.jockey, kinryo: p.jockeyWeight })),
          };
        });
        if (ruleFailed) count.ruleError++;
        count.races++;
        out.write(JSON.stringify({ id: key, date, venue: card.venue, horses: list, refunds: result.refunds }) + "\n");
      } catch (e) { count.error++; errors.add(e instanceof Error ? e.message : String(e)); }
    }
  }
  await new Promise<void>(r => out.end(() => r()));
  writeFileSync(join(work, "collect.json"), JSON.stringify({ ...count, errors: [...errors].slice(0, 5) }));
  console.log(JSON.stringify(count), [...errors].slice(0, 5));
}

main().catch(e => { console.error(e); writeFileSync(join(work, "error.txt"), e instanceof Error ? e.message : String(e)); process.exit(1); });
