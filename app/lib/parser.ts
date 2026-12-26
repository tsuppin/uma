import { Horse, PastRace, Race, RaceResult } from "../types";
import { generateId } from "./storage";

// ==========================================
// フォーマット自動判別
// ==========================================
export function detectFormat(text: string): "jra" | "jra_official" | "nar" | "rakuten" | "rakuten_result" {
  if (text.includes("楽天競馬") || text.includes("Rakuten Mobile")) {
    if (text.includes("競走成績") && text.includes("■全着順")) return "rakuten_result";
    return "rakuten";
  }
  if (text.includes("JRA 日本中央競馬会") || text.includes("ホーム>競馬メニュー>出馬表")) return "jra_official";
  if (/枠\d[白黒赤青黄緑橙桃]/.test(text)) return "jra_official";
  const venue = extractVenue(text);
  const jraTracks = ["東京", "中山", "京都", "阪神", "中京", "新潟", "福島", "小倉", "函館", "札幌"];
  
  if (venue && !jraTracks.includes(venue)) return "nar";
  if (text.includes("本賞金") || text.includes("ダ短") || text.includes("ダマ")) return "nar"; // 楽天競馬等の特有フォーマット
  
  return "jra";
}

export function estimateStyle(pastRaces: PastRace[]): Horse["style"] {
  if (pastRaces.length === 0) return "中団";
  let frontCount = 0, midCount = 0, backCount = 0;

  pastRaces.forEach(pr => {
    if (pr.passingPositions) {
      const pos = pr.passingPositions.split('-').map(Number);
      const firstPos = pos[0];
      if (firstPos === 1) frontCount += 2;
      else if (firstPos <= 4) frontCount++;
      else if (firstPos <= 8) midCount++;
      else backCount++;
    }
  });

  if (frontCount > midCount && frontCount > backCount) return frontCount >= 3 ? "逃げ" : "先行";
  if (backCount > frontCount && backCount > midCount) return "差し";
  return "中団";
}

const ALL_TRACKS = [
  // 中央
  "東京", "中山", "京都", "阪神", "中京", "新潟", "福島", "小倉", "函館", "札幌",
  // 地方
  "大井", "川崎", "船橋", "浦和", "門別", "盛岡", "水沢", "金沢", "笠松", "名古屋", "園田", "姫路", "高知", "佐賀", "帯広"
];

export function extractVenue(text: string): string | null {
  // レース情報が集まっている先頭100行程度から検索する（馬名や所属による誤爆を防ぐため）
  const headLines = text.split("\n").slice(0, 100).join("\n");
  
  let bestTrack: string | null = null;
  let minIndex = Infinity;

  const updateBest = (track: string, idx: number) => {
    if (idx !== -1 && idx < minIndex) {
      minIndex = idx;
      bestTrack = track;
    }
  };

  // パターン1: 競馬場名の直後（または 〇日、競馬場 を挟んで）にレース番号が来るパターンを最優先
  // 例: 「東京11R」「東京 11レース」「3回東京5日 1レース」「中山競馬場\n11レース」
  for (const track of ALL_TRACKS) {
    const regex = new RegExp(`${track}(?:競馬場)?(?:\\s*[0-9０-９]+日(?:目)?)?\\s*[0-9０-９]+(?:R|レース)`);
    const match = regex.exec(headLines);
    if (match) {
      updateBest(track, match.index);
    }
  }

  if (bestTrack) return bestTrack;

  // パターン2: 〇回〇〇〇日 (レース番号が離れている場合のフォールバック)
  const kaiMatch = headLines.match(/[0-9０-９]+回\s*([^0-9０-９]+?)\s*[0-9０-９]+日/);
  if (kaiMatch) {
     for (const track of ALL_TRACKS) {
       if (kaiMatch[1].includes(track)) return track;
     }
  }
  
  // パターン3: 〇〇競馬場
  for (const track of ALL_TRACKS) {
    const idx = headLines.indexOf(`${track}競馬場`);
    updateBest(track, idx);
  }

  if (bestTrack) return bestTrack;

  // 単純な出現確認（ヘッダー部分のみ）
  for (const track of ALL_TRACKS) {
    const idx = headLines.indexOf(track);
    updateBest(track, idx);
  }
  
  return bestTrack;
}

// ==========================================
// NAR出馬表パーサー（地方競馬）- フルデータ対応版
// ==========================================
export function parseNARText(rawText: string): {
  horses: Horse[]; venue: string; raceNumber: number;
  date: string; distance: number; surface: Race["surface"];
  condition: Race["condition"]; headCount: number; raceName: string;
  startTime?: string; weather?: string;
} {
  const lines = rawText.split("\n").map(l => l.trim());

  let date = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();
  let venue = extractVenue(rawText) || "";
  let raceNumber = 1, distance = 1200, headCount = 0, raceName = "";
  const surface: Race["surface"] = "ダート";
  let condition: Race["condition"] = "良";
  let startTime = "";
  let weather = "";

  for (let i = 0; i < Math.min(lines.length, 25); i++) {
    const l = lines[i];
    if (!l) continue;

    // 日付: 2026/5/12
    const dateM = l.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
    if (dateM) date = `${dateM[1]}-${String(dateM[2]).padStart(2,"0")}-${String(dateM[3]).padStart(2,"0")}`;

    // 開催場・R: 川崎 11R
    const venueM = l.match(/^(.+?)\s+(\d+)R$/);
    if (venueM) { venue = venueM[1].trim(); raceNumber = parseInt(venueM[2]); }

    // 距離・頭数・発走時刻: 900m    12頭    発走20:15
    const distM = l.match(/(\d+)m/);
    if (distM) distance = parseInt(distM[1]);
    const hcM = l.match(/(\d+)頭/);
    if (hcM) headCount = parseInt(hcM[1]);
    const stM = l.match(/発走\s*(\d{2}:\d{2})/);
    if (stM) startTime = stM[1];

    // 天候・馬場状態: 天候：晴 馬場状態：良
    const weatherM = l.match(/天候[：:]\s*(.+?)(?:\s|$)/) || l.match(/天候[：:]\s*([^\s]+)/);
    if (weatherM) weather = weatherM[1].trim().split(" ")[0];
    const condM = l.match(/馬場状態[：:]\s*(.+?)(?:\s|$)/) || l.match(/馬場状態[：:]\s*([^\s]+)/);
    if (condM) {
      const c = condM[1].trim().split(" ")[0];
      if ((["良","稍重","重","不良"] as string[]).includes(c)) condition = c as Race["condition"];
    }

    // レース名
    if (i === 2 && !venueM && !dateM && !distM) {
      raceName = l;
    }
  }

  if (!raceName) {
    for (let i = 0; i < Math.min(lines.length, 10); i++) {
      const l = lines[i];
      if (l.includes("特別") || l.includes("オープン") || l.includes("チャレンジ") || l.includes("重賞") || l.includes("スプリント")) {
        raceName = l;
        break;
      }
    }
  }

  const blockStarts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^[1-8][\t\s]+(?:[1-9]|1[0-8])[\t\s]+[^\t\s]+/.test(l) && /[ァ-ヶー]/.test(l)) {
      if (!l.includes("頭") && !l.includes("番") && !l.includes("人") && !l.includes("kg") && !l.includes("m") && !l.includes(":") && !l.includes("3F") && !l.includes("着") && !l.match(/\d{2}\/\d{2}\/\d{2}/)) {
        blockStarts.push(i);
      }
    }
  }

  const horses: Horse[] = [];
  for (let bi = 0; bi < blockStarts.length; bi++) {
    const start = blockStarts[bi];
    const end = bi + 1 < blockStarts.length ? blockStarts[bi + 1] : lines.length;
    const h = parseNARHorse(lines.slice(start, end));
    if (h?.name) horses.push(h as Horse);
  }

  return {
    horses, venue, raceNumber, date, distance, surface, condition,
    headCount: headCount || horses.length, raceName,
    startTime: startTime || undefined, weather: weather || undefined
  };
}

function parseNARHorse(lines: string[]): Partial<Horse> | null {
  if (!lines[0]) return null;

  const hp = lines[0].trim().split(/[\t\s]+/);
  if (hp.length < 3) return null;

  // 調教情報の抽出
  let trainingTime = "";
  let trainingRating = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const hasCourse = trimmed.includes("坂路") || trimmed.includes("南W") || trimmed.includes("ウッド") || 
                      trimmed.includes("Ｗ") || trimmed.includes("坂") || trimmed.includes("芝") || 
                      trimmed.includes("ポリ") || trimmed.includes("ダート") || trimmed.includes("ＤＰ");
    const hasTimePattern = /\d{2}\.\d[ \t\-\s]*\d{2}\.\d/g.test(trimmed) || 
                           /\d{2}\.\d[ \t\-\s]*-\d{2}\.\d/g.test(trimmed) || 
                           trimmed.includes("馬なり") || trimmed.includes("強め") || trimmed.includes("一杯");
    if (hasCourse && (hasTimePattern || trimmed.match(/\d{2}\.\d/))) {
      trainingTime = trimmed;
    }
    const ratingMatch = trimmed.match(/(?:調教評価|追切評価|調教|評価)[\s:：]*(S|[A-C][+-]?)/i) || 
                        trimmed.match(/^[【\s]*(S|[A-C][+-]?)[】\s]*$/);
    if (ratingMatch) {
      trainingRating = ratingMatch[1].toUpperCase();
    }
  }

  const frame = parseInt(hp[0]);
  const number = parseInt(hp[1]);
  const rawName = hp[2] || "";
  let name = rawName;
  let belonging = "";

  const nameBelongingM = rawName.match(/^(.+?)\((.+?)\)$/);
  if (nameBelongingM) {
    name = nameBelongingM[1].trim();
    belonging = nameBelongingM[2].trim();
  }

  let sire = "";
  let dam = "";
  let gender: Horse["gender"] = "牡";
  let age = 3;
  let coatColor = "";
  let weight = 480;
  let weightChange = 0;
  let jockey = "";
  let kinryo = 54;
  let trainer = "";
  let owner = "";
  let breeder = "";
  let transferFrom = "";
  let jraEarnings = 0;
  let stableLocation = "";

  let pastRaceStartIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    const isPastRaceHeader = /^(?:\d+|取消|除外|中止|失格)\s+\d{2}\/\d{2}\/\d{2}/.test(l) || /^(?:\d+|取消|除外|中止|失格)\t\d{2}\/\d{2}\/\d{2}/.test(l);
    if (isPastRaceHeader) {
      pastRaceStartIdx = i;
      break;
    }
  }

  const profileEndIdx = pastRaceStartIdx !== -1 ? pastRaceStartIdx : lines.length;

  let kinryoIdx = -1;
  for (let i = 1; i < profileEndIdx; i++) {
    const l = lines[i].trim();
    if (l.match(/^\(\d{2,3}(?:\.\d)?\)$/)) {
      kinryoIdx = i;
      break;
    }
  }

  for (let i = 1; i < profileEndIdx; i++) {
    const l = lines[i].trim();
    if (!l) continue;

    if (l.includes("父") && !sire) {
      sire = l.replace(/^.*?父\s+/, "").trim();
    } else if (l.includes("母") && !dam) {
      dam = l.replace(/^.*?母\s+/, "").trim();
    } else if (l.match(/^[牡牝セ]|せん/) && l.match(/\d+/)) {
      const gm = l.match(/([牡牝セ]|せん)(\d+)/);
      if (gm) {
        gender = (gm[1] === "セ" || gm[1] === "せん") ? "セン" : gm[1] as Horse["gender"];
        age = parseInt(gm[2]);
      }
    } else if (l.match(/^(?:栗|栃栗|鹿|黒鹿|青鹿|青|芦|白|粕)毛$/)) {
      coatColor = l;
    } else if (l.match(/^\d+kg$/)) {
      weight = parseInt(l);
    } else if (l.match(/^\(([±+-]?\d+|初出走|[\d]+|±\d+)\)$/)) {
      const wcm = l.match(/\(([±+-]?\d+|初出走|[\d]+|±\d+)\)/);
      if (wcm) {
        const val = wcm[1].replace("±", "");
        weightChange = val === "初出走" ? 0 : parseInt(val) || 0;
      }
    } else if (l.includes("本賞金") || l.includes("収得賞金") || l.includes("賞金")) {
      const prizeM = l.match(/(?:本賞金|収得賞金|賞金)[：:]?\s*([\d,]+)/);
      if (prizeM) {
        const rawPrize = parseInt(prizeM[1].replace(/,/g, ""));
        jraEarnings = rawPrize < 100000 ? rawPrize : Math.round(rawPrize / 10000);
      }
    }
  }

  if (kinryoIdx !== -1) {
    const kMatch = lines[kinryoIdx].trim().match(/^\((\d{2,3}(?:\.\d)?)\)$/);
    if (kMatch) kinryo = parseFloat(kMatch[1]);

    if (kinryoIdx - 1 >= 0) jockey = lines[kinryoIdx - 1].trim();
    if (kinryoIdx + 1 < profileEndIdx) {
      const rawTrainer = lines[kinryoIdx + 1].trim();
      trainer = rawTrainer;
      const trainerBelongingM = rawTrainer.match(/^(.+?)\((.+?)\)$/) || rawTrainer.match(/^(.+?)（(.+?)）$/);
      if (trainerBelongingM) {
        trainer = trainerBelongingM[1].trim();
        stableLocation = trainerBelongingM[2].trim();
      }
    }
    if (kinryoIdx + 2 < profileEndIdx) owner = lines[kinryoIdx + 2].trim();
    if (kinryoIdx + 3 < profileEndIdx) breeder = lines[kinryoIdx + 3].trim();
  }

  // ==========================================
  // 過去走データのパース
  // ==========================================
  const pastRaces: PastRace[] = [];
  if (pastRaceStartIdx !== -1) {
    let pIdx = pastRaceStartIdx;
    while (pIdx < lines.length && pastRaces.length < 5) {
      const l1 = lines[pIdx]?.trim() || "";
      if (!l1) { pIdx++; continue; }

      const isPastRaceHeader = /^(?:\d+|取消|除外|中止|失格)\s+\d{2}\/\d{2}\/\d{2}/.test(l1) || /^(?:\d+|取消|除外|中止|失格)\t\d{2}\/\d{2}\/\d{2}/.test(l1);
      if (!isPastRaceHeader) {
        pIdx++;
        continue;
      }

      const p1 = l1.split(/[\t\s]+/);
      if (p1.length < 3) { pIdx++; continue; }

      const rawResult = p1[0];
      const isNumericResult = /^\d+$/.test(rawResult);
      const prResult = isNumericResult ? parseInt(rawResult) : 0;

      const dateMatch = p1[1].match(/(\d{2})\/(\d{2})\/(\d{2})/);
      const prDate = dateMatch ? `20${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : "";
      const prVenue = p1[2] || "";
      
      const courseAttr = p1[3] || "";
      const directionM = courseAttr.match(/([右左]|直線)/);
      const prDirection = directionM ? directionM[1] as PastRace["direction"] : "";
      const distMatch = courseAttr.match(/(\d+)m/);
      const prDist = distMatch ? parseInt(distMatch[1]) : 0;
      const prSurf: PastRace["surface"] = courseAttr.includes("障") ? "障害" : (courseAttr.includes("芝") ? "芝" : "ダート");

      const prCond = (p1[4] || "良") as PastRace["condition"];

      pIdx++;

      const prRaceClass = lines[pIdx]?.trim() || "";
      pIdx++;

      const nextLine = lines[pIdx]?.trim() || "";
      const isNextHeader = /^(?:\d+|取消|除外|中止|失格)\s+\d{2}\/\d{2}\/\d{2}/.test(nextLine) || /^(?:\d+|取消|除外|中止|失格)\t\d{2}\/\d{2}\/\d{2}/.test(nextLine);

      let prHeadCount = 0;
      let prFrameNumber = 0;
      let prPopularity = 0;
      let prJockey = "";
      let prKinryo = 0;
      let prWeight = 480;
      let passingPositions = "";
      let prTime = "";
      let last3fTime = "";
      let winnerName = "";
      let timeDiff = 0;

      if (!isNextHeader && pIdx < lines.length) {
        const l3 = lines[pIdx]?.trim() || "";
        const p3 = l3.split(/[\t\s]+/);
        
        const hcMatch = l3.match(/(\d+)頭/);
        if (hcMatch) prHeadCount = parseInt(hcMatch[1]);

        const fnMatch = l3.match(/(\d+)番/);
        if (fnMatch) prFrameNumber = parseInt(fnMatch[1]);

        const popMatch = l3.match(/(\d+)人/);
        if (popMatch) prPopularity = parseInt(popMatch[1]);

        let jockeyFound = false;
        p3.forEach(part => {
          if (part.includes("頭") || part.includes("番") || part.includes("人")) return;
          if (part.match(/^\d{3}kg$/)) {
            prWeight = parseInt(part);
          } else if (part.match(/^\d{2}\.\d$/)) {
            prKinryo = parseFloat(part);
          } else if (part.match(/^\d+(?:-\d+)+$/)) {
            passingPositions = part;
          } else if (part.length >= 2 && part.length <= 5 && !jockeyFound) {
            prJockey = part;
            jockeyFound = true;
          }
        });

        pIdx++;

        const l4 = lines[pIdx]?.trim() || "";
        if (l4) {
          const timeMatch = l4.match(/^(\d+:\d+[:.]\d+)/) || l4.match(/^(\d+[:.]\d+)/);
          if (timeMatch) {
            prTime = timeMatch[1].replace(/:(\d+)$/, ".$1");
          }

          const last3fMatch = l4.match(/\((\d{2}\.\d)\)/);
          if (last3fMatch) last3fTime = last3fMatch[1];

          const winnerMatch = l4.match(/\s+([^\s\(\)]+?)\(([-+]\d+\.\d+)\)/) || l4.match(/\s+([^\s\(\)]+?)\(([-+]\d+)\)/);
          if (winnerMatch) {
            winnerName = winnerMatch[1].trim();
            timeDiff = parseFloat(winnerMatch[2]);
          }
        }
        pIdx++;
      }

      if (prDate) {
        pastRaces.push({
          date: prDate,
          venue: prVenue,
          raceName: prRaceClass,
          raceClass: prRaceClass,
          distance: prDist,
          direction: prDirection || undefined,
          surface: prSurf,
          condition: prCond,
          result: prResult,
          headCount: prHeadCount || undefined,
          frameNumber: prFrameNumber || undefined,
          popularity: prPopularity || undefined,
          jockeyWeight: prKinryo || undefined,
          time: prTime,
          corner4Position: passingPositions ? parseInt(passingPositions.split('-').pop() || "5") : 5,
          cornerOuterCount: 1,
          passingPositions: passingPositions || undefined,
          last3fTime: last3fTime || undefined,
          weight: prWeight,
          jockey: prJockey,
          winnerName: winnerName || undefined,
          timeDiff: timeDiff || undefined,
          odds: 0,
          prize: 0
        });
      }
    }
  }

  const calculatedStyle = estimateStyle(pastRaces);
 
  // JRAからの転入自動検知
  let detectedTransfer = transferFrom;
  let detectedJRAEarnings = jraEarnings;
 
  if (belonging === "中央" || belonging === "ＪＲＡ" || belonging === "JRA") {
    detectedTransfer = "JRA";
  }
 
  const jraVenues = ["東京", "中山", "京都", "阪神", "中京", "新潟", "福島", "小倉", "函館", "札幌"];
  const hasJRAPastRace = pastRaces.some(pr => jraVenues.includes(pr.venue));
  if (hasJRAPastRace) {
    detectedTransfer = "JRA";
    if (detectedJRAEarnings === 0) {
      // 過去走の賞金からJRA収得賞金を概算 (万単位)
      const totalPrize = pastRaces.reduce((sum, pr) => {
        if (jraVenues.includes(pr.venue)) {
          return sum + (pr.prize || 0);
        }
        return sum;
      }, 0);
      detectedJRAEarnings = totalPrize;
    }
  }
 
  return {
    id: generateId(),
    number,
    frame,
    name,
    belonging: belonging || undefined,
    age,
    gender,
    coatColor: coatColor || undefined,
    weight,
    weightChange,
    jockey,
    jockeyWeight: kinryo,
    trainer,
    owner,
    breeder: breeder || undefined,
    sire,
    dam,
    bms: "",
    bloodline: sire || "",
    style: calculatedStyle,
    odds: 0,
    popularity: 0,
    pastRaces,
    stableLocation: stableLocation || belonging || "地方",
    transferFrom: detectedTransfer || undefined,
    jraEarnings: detectedJRAEarnings || undefined,
    trainingTime: trainingTime || undefined,
    trainingRating: trainingRating || undefined
  };
}

// ==========================================
// JRA出馬表パーサー（中央競馬）- フルデータ対応版
// ==========================================
export function parseJRAText(rawText: string): {
  horses: Horse[]; venue: string; raceNumber: number;
  date?: string; raceName?: string; distance?: number; surface?: Race["surface"]; condition?: Race["condition"]; headCount?: number;
  cushionValue?: number; moistureContent?: number; temporaryFencePosition?: string;
} {
  const lines = rawText.split("\n").map(l => l.trim());

  // ヘッダー解析: "3回京都6日 11R" または "3回京都6日 11レース"
  // 発走時刻などが間に入る場合があるため別々にパースする
  const venue = extractVenue(rawText) || "";
  const raceMatch = rawText.match(/([0-9０-９]+)\s*(?:R|レース)/);
  const raceNumber = raceMatch ? parseInt(raceMatch[1].replace(/[０-９]/g, (s: string) => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))) : 1;

  const dateMatch = rawText.match(/([0-9０-９]{4})年([0-9０-９]{1,2})月([0-9０-９]{1,2})日/);
  const date = dateMatch ? `${dateMatch[1].replace(/[０-９]/g, (s: string) => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))}-${String(parseInt(dateMatch[2].replace(/[０-９]/g, (s: string) => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)))).padStart(2,"0")}-${String(parseInt(dateMatch[3].replace(/[０-９]/g, (s: string) => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)))).padStart(2,"0")}` : (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();

  // レース名・距離・馬場・条件
  let raceName = "";
  let distance = 0;
  let surface: Race["surface"] = "ダート";
  let condition: Race["condition"] = "良";
  for (let i = 0; i < Math.min(lines.length, 100); i++) {
    const l = lines[i];
    const dm = l.match(/([0-9０-９]{3,4})\s*(ダ|芝|障)/);
    if (dm) { distance = parseInt(dm[1].replace(/[０-９]/g, (s: string) => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))); surface = dm[2] === "障" ? "障害" : (dm[2] === "芝" ? "芝" : "ダート"); }
    if (/^(良|稍重|重|不良)$/.test(l) && !condition) condition = l as Race["condition"];
    if (l.match(/(S|G)[Ⅰ-Ⅲ]|リステッド|特別|勝クラス|OP|オープン/) && !raceName) raceName = l;
  }

  // レース結果フォーマットの判定とパース
  const isResultFormat = rawText.includes("着順") && rawText.includes("馬名") && rawText.includes("タイム") && rawText.includes("払戻金");
  if (isResultFormat) {
    let resultBlockStarts: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (/^\d+\s*[\t　]+\s*枠\d/.test(lines[i])) {
        resultBlockStarts.push(i);
      }
    }
    const horses: Horse[] = [];
    for (let bi = 0; bi < resultBlockStarts.length; bi++) {
      const start = resultBlockStarts[bi];
      const end = (bi < resultBlockStarts.length - 1) ? resultBlockStarts[bi+1] : start + 6;
      const blockLines = lines.slice(start, end).filter(l => l !== "");
      
      const combinedStr = blockLines.join("\t");
      const combined = combinedStr.split(/\t+/).map(s => s.trim()).filter(s => s !== "");
      
      let frame = 0, number = 0, name = "", gender: "牡"|"牝"|"セン" = "牡", age = 3, kinryo = 55, jockey = "";
      let horseWeight = 0, horseWeightChange = 0, trainer = "", popularity = 0;
      
      if (combined.length >= 7) {
        const frameMatch = combined[1].match(/枠(\d)/);
        if (frameMatch) frame = parseInt(frameMatch[1]);
        number = parseInt(combined[2]) || 0;
        name = combined[3].replace("ブリンカー着用", "");
        
        const gaMatch = combined[4].match(/^([牡牝セ]|せん)(\d+)/);
        if (gaMatch) {
          gender = (gaMatch[1] === "セ" || gaMatch[1] === "せん") ? "セン" : (gaMatch[1] as "牡"|"牝");
          age = parseInt(gaMatch[2]);
        }
        kinryo = parseFloat(combined[5]) || 55;
        jockey = combined[6];
        
        for (let j = 7; j < combined.length; j++) {
          const field = combined[j];
          const wm = field.match(/^(\d{3})(?:\(([+-]?\d+|初出走)\))?$/);
          if (wm) {
            horseWeight = parseInt(wm[1]);
            if (wm[2]) horseWeightChange = wm[2] === "初出走" ? 0 : (parseInt(wm[2]) || 0);
            if (j + 1 < combined.length) trainer = combined[j+1];
            if (j + 2 < combined.length) popularity = parseInt(combined[j+2]) || 0;
            break;
          }
        }
        
        horses.push({
          id: `H${number}`, number, frame, name, age, gender, coatColor: "", weight: horseWeight, weightChange: horseWeightChange,
          jockey, jockeyWeight: kinryo, trainer, owner: "", sire: "", dam: "", bms: "", bloodline: "", style: "",
          pastRaces: [], popularity
        });
      }
    }
    return { horses, venue, raceNumber, raceName, date, distance: distance || undefined, surface, condition, headCount: horses.length };
  }

  // クッション値、含水率、仮柵位置の自動抽出
  let cushionValue: number | undefined;
  let moistureContent: number | undefined;
  let temporaryFencePosition: string | undefined;

  const fenceM = rawText.match(/([A-D])コース/);
  if (fenceM) temporaryFencePosition = fenceM[1];

  const cushionM = rawText.match(/クッション値[：:\s]*(\d+\.?\d*)/);
  if (cushionM) cushionValue = parseFloat(cushionM[1]);

  const moistureM = rawText.match(/含水率[：:\s]*(?:芝)?(\d+\.?\d*)/) || rawText.match(/含水率[：:\s]*(\d+\.?\d*)%/);
  if (moistureM) moistureContent = parseFloat(moistureM[1]);

  const blockStarts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    // 枠番の検出を大幅に強化 (行頭のスペース、枠と数値の間のスペース/タブ/全角スペースの揺れに完全対応)
    if (/^[\s\t　]*枠[\s\t　]*\d/.test(lines[i])) {
      blockStarts.push(i);
    } 
    // 最新フォーマット: 1 1 スナッピードレッサ などの 枠番 馬番 馬名 のパターン
    else if (/^[1-8][\t\s]+(?:[1-9]|1[0-8])[\t\s]+[^\t\s]+/.test(l) && /[ァ-ヶー]/.test(l)) {
      if (!l.includes("頭") && !l.includes("番") && !l.includes("人") && !l.includes("kg") && !l.includes("m") && !l.includes(":") && !l.includes("3F") && !l.includes("着") && !l.match(/\d{2}\/\d{2}\/\d{2}/)) {
        blockStarts.push(i);
      }
    }
    // テーブル形式でのコピペ: 行1=枠, 行2=馬番
    else if (i < lines.length - 2 && /^[1-8]$/.test(l) && /^[1-9]$|^1[0-8]$/.test(lines[i+1].trim())) {
      blockStarts.push(i);
    }
    // テーブル形式でのコピペ2: 行1=枠と馬番 (スペース区切り), 行2=馬名
    else if (i < lines.length - 1 && /^[1-8][\s\t　]+(?:[1-9]|1[0-8])$/.test(l)) {
      blockStarts.push(i);
    }
  }

  const horses: Horse[] = [];
  for (let bi = 0; bi < blockStarts.length; bi++) {
    const start = blockStarts[bi];
    const end = bi + 1 < blockStarts.length ? blockStarts[bi + 1] : lines.length;
    const h = parseJRAHorse(lines.slice(start, end));
    if (h?.name) horses.push(h as Horse);
  }

  return { 
    horses, venue, raceNumber, raceName, date, distance: distance || undefined, surface, condition, headCount: horses.length,
    cushionValue, moistureContent, temporaryFencePosition
  };
}

function parseJRAHorse(lines: string[]): Partial<Horse> | null {
  if (!lines[0]) return null;

  // 調教情報の抽出
  let trainingTime = "";
  let trainingRating = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const hasCourse = trimmed.includes("坂路") || trimmed.includes("南W") || trimmed.includes("ウッド") || 
                      trimmed.includes("Ｗ") || trimmed.includes("坂") || trimmed.includes("芝") || 
                      trimmed.includes("ポリ") || trimmed.includes("ダート") || trimmed.includes("ＤＰ");
    const hasTimePattern = /\d{2}\.\d[ \t\-\s]*\d{2}\.\d/g.test(trimmed) || 
                           /\d{2}\.\d[ \t\-\s]*-\d{2}\.\d/g.test(trimmed) || 
                           trimmed.includes("馬なり") || trimmed.includes("強め") || trimmed.includes("一杯");
    if (hasCourse && (hasTimePattern || trimmed.match(/\d{2}\.\d/))) {
      trainingTime = trimmed;
    }
    const ratingMatch = trimmed.match(/(?:調教評価|追切評価|調教|評価)[\s:：]*(S|[A-C][+-]?)/i) || 
                        trimmed.match(/^[【\s]*(S|[A-C][+-]?)[】\s]*$/);
    if (ratingMatch) {
      trainingRating = ratingMatch[1].toUpperCase();
    }
  }

  let frame = 1;
  let number = 0;
  let name = "";
  let idx = 1;
  let hasBlinker = false;

  let trainer = "";
  let stableLocation = "";
  let sire = "", dam = "", bms = "";
  let odds = 0, popularity = 0;
  let horseWeight = 480, horseWeightChange = 0;
  let gender: Horse["gender"] = "牡"; let age = 4;
  let coatColor = "";
  let kinryo = 55;
  let jockey = "";
  let owner = "";
  let breeder = "";

  const frameMatch = lines[0].match(/枠[\s\t　]*(\d)/);
  if (frameMatch) {
    frame = parseInt(frameMatch[1]);
  }

  // 1 1 スナッピードレッサ のようなパターンを抽出
  const multiMatch = lines[0].match(/^(\d+)[\s\t　]+(\d+)[\s\t　]+([^\s\t　]+)/);
  if (multiMatch) {
    frame = parseInt(multiMatch[1]);
    number = parseInt(multiMatch[2]);
    name = multiMatch[3];
  } else {
    // 枠と馬番だけが同じ行にあるパターン (例: "1 1" や "1\t1")
    const twoNumMatch = lines[0].match(/^(\d+)[\s\t　]+(\d+)$/);
    if (twoNumMatch) {
      frame = parseInt(twoNumMatch[1]);
      number = parseInt(twoNumMatch[2]);
    } else {
      const tabParts = lines[0].split(/\t/);
      if (tabParts.length > 1 && /^\d+$/.test(tabParts[1].trim())) {
        frame = parseInt(tabParts[0].trim()) || frame;
        number = parseInt(tabParts[1].trim());
      }
    }
  }

  if (!name) {
    // 馬番のパースを極限まで頑健化 (前後のスペース・タブのトリム、ブリンカーや空行の自動スキップに対応)
    if (!number) {
      while (idx < lines.length) {
        const cleanLine = (lines[idx] || "").trim();
        if (/^\d+$/.test(cleanLine)) {
          number = parseInt(cleanLine);
          idx++;
          break;
        }
        if (cleanLine === "" || cleanLine.includes("勝負服") || cleanLine === "ブリンカー" || /^\[[外地抽]\]$/.test(cleanLine)) {
          idx++;
        } else {
          break;
        }
      }
    }

    // Skip any pre-name elements like "勝負服", "ブリンカー", or icons
    while (idx < lines.length) {
      const cleanLine = (lines[idx] || "").trim();
      if (cleanLine === "" || cleanLine.includes("勝負服") || cleanLine.includes("ブリンカー") || /^\[[外地抽]\]$/.test(cleanLine)) {
        if (cleanLine.includes("ブリンカー")) hasBlinker = true;
        idx++;
      } else {
        break;
      }
    }

    // カタカナの「マルガイ」「マルチ」の誤削除を廃止し、正式な馬名そのまま登録する
    name = (lines[idx] || "").trim(); idx++;

    // 直後の数行を先読みして、馬主・生産牧場・調教師を順に取得するパターン (Netkeiba JRA出馬表縦並び)
    const tempLines: {text: string, idx: number}[] = [];
    let tempIdx = idx;
    while(tempIdx < lines.length && tempLines.length < 4) {
       const cl = lines[tempIdx].trim();
       if(cl !== "" && !/^\d+$/.test(cl) && !cl.includes("勝負服")) {
          tempLines.push({text: cl, idx: tempIdx});
       }
       tempIdx++;
    }
    if (tempLines.length >= 4 && (tempLines[3].text.startsWith("父：") || tempLines[3].text.startsWith("父:"))) {
       owner = tempLines[0].text;
       breeder = tempLines[1].text;
       const tmMatch = tempLines[2].text.match(/^(.+?)\s*[\(（]([栗美][東浦])[\)）]/);
       if (tmMatch) {
         trainer = tmMatch[1].trim();
         stableLocation = tmMatch[2];
       } else {
         trainer = tempLines[2].text;
       }
       idx = tempLines[3].idx; // Advance idx to the '父：' line so the main loop can parse pedigree
    }

    while (idx < lines.length && (lines[idx] === "" || /^\d+$/.test(lines[idx].trim()) || lines[idx].includes("勝負服"))) {
      if (idx >= tempLines[3]?.idx) break; // If we advanced, don't skip over Sire
      idx++;
    }
  } else {
    while (idx < lines.length) {
      const cleanLine = (lines[idx] || "").trim();
      if (cleanLine === "" || cleanLine.includes("勝負服") || cleanLine.includes("ブリンカー") || /^\[[外地抽]\]$/.test(cleanLine)) {
        if (cleanLine.includes("ブリンカー")) hasBlinker = true;
        idx++;
      } else {
        break;
      }
    }
  }

  // Extract remaining fields using heuristics to handle different copy-paste layouts (table vs list)
  const unrecognizedLines: string[] = [];
  while (idx < lines.length) {
    const l = (lines[idx] || "").trim();
    
    if (l === "" || l.includes("勝負服") || l === "B" || l === "☆" || l === "勝負服の画像" || l === "ブリンカー") {
      idx++; continue;
    }

    // Past races start
    if (l.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/)) {
      break;
    }

    // Gender and Age
    const gm = l.match(/^([牡牝セ]|せん)(\d+)(?:\/(.*))?$/);
    if (gm) {
      gender = (gm[1] === "セ" || gm[1] === "せん") ? "セン" : gm[1] as "牡"|"牝";
      age = parseInt(gm[2]);
      if (gm[3]) coatColor = gm[3].trim();
      idx++; continue;
    }

    // Horse Weight (e.g. "474kg(+14)" or "474kg")
    const wm = l.match(/^(\d{3})(?:kg)?(?:\(([+-]?\d+|初出走)\))?$/);
    if (wm) {
      horseWeight = parseInt(wm[1]);
      if (wm[2]) {
        horseWeightChange = wm[2] === "初出走" ? 0 : parseInt(wm[2]) || 0;
      }
      idx++;
      continue;
    }

    // Kinryo (55.0) or Kinryo + Jockey (e.g. "55.0 ルメール", "55.0☆ルメール", "55.0(ルメール)")
    const kinryoJockeyMatch = l.match(/^(\d{2}(?:\.\d)?)(?:kg)?\s*[☆△▲◇☆★]?\s*([^\d\.\s\(（]+)/);
    
    if (kinryoJockeyMatch && kinryoJockeyMatch[2].trim() !== "kg" && parseFloat(kinryoJockeyMatch[1]) >= 48 && parseFloat(kinryoJockeyMatch[1]) <= 65) {
      kinryo = parseFloat(kinryoJockeyMatch[1]);
      jockey = kinryoJockeyMatch[2].replace(/^[☆△▲◇☆★]/, "").trim();
      idx++;
      continue;
    } else if (l.match(/^\d{2}\.\dkg$/) || (l.match(/^\d{2}\.\d$/) && parseFloat(l) >= 48 && parseFloat(l) <= 65)) {
      kinryo = parseFloat(l.replace("kg", "")); 
      idx++; 
      
      // Usually Jockey comes right after Kinryo in table format
      let tempIdx = idx;
      while(tempIdx < lines.length && lines[tempIdx].trim() === "") tempIdx++;

      if (tempIdx < lines.length && !lines[tempIdx].match(/\d/)) {
        const nextLine = lines[tempIdx].trim();
        const isOwner = nextLine.includes("(有)") || nextLine.includes("(株)") || nextLine.includes("レーシング") || nextLine.includes("ファーム") || nextLine.includes("ホールディングス") || nextLine.includes("牧場") || nextLine.includes("クラブ") || nextLine.includes("組合");
        
        if (isOwner) {
           if (!owner) owner = nextLine;
           idx = tempIdx + 1;
        } else {
           jockey = nextLine.replace(/^[☆△▲◇☆★]/, "").trim();
           idx = tempIdx + 1;
        }
      }

      // Usually Trainer comes after Jockey
      if (idx < lines.length && !lines[idx].match(/\d/) && !trainer) {
        const tmLine = lines[idx].trim();
        const tmMatch = tmLine.match(/^(.+?)\s*[\(（]([栗美][東浦])[\)）]/);
        if (tmMatch) {
          trainer = tmMatch[1].trim();
          stableLocation = tmMatch[2];
        } else {
          // Netkeiba sometimes has "栗東" then "木村" on next line
          if (tmLine.match(/^[栗美][東浦]$/)) {
            stableLocation = tmLine;
            idx++;
            if (idx < lines.length) trainer = lines[idx].trim();
          } else {
            trainer = tmLine;
          }
        }
        idx++;
      }
      
      continue;
    }

    // Odds
    if (l.match(/^[\d\.]+$/)) {
      const val = parseFloat(l);
      if (!isNaN(val) && val > 0) {
        odds = val;
        idx++;
        continue;
      }
    }

    // Popularity (e.g. "13番人気" or "(13番人気)")
    const pm = l.match(/^\(?(\d+)番人気\)?$/);
    if (pm) { popularity = parseInt(pm[1]); idx++; continue; }

    // Trainer with stable
    const tm = l.match(/^(.+?)\s*[\(（]([栗美][東浦])[\)）]$/);
    if (tm && !trainer) { trainer = tm[1].trim(); stableLocation = tm[2]; idx++; continue; }

    // Pedigree
    if (l.startsWith("父：") || l.startsWith("父:")) {
      if (unrecognizedLines.length >= 3) {
        if (!owner) owner = unrecognizedLines[unrecognizedLines.length - 3];
        if (!breeder) breeder = unrecognizedLines[unrecognizedLines.length - 2];
        if (!trainer) {
          trainer = unrecognizedLines[unrecognizedLines.length - 1];
          const tm = trainer.match(/^(.+?)\s*[\(（]([栗美][東浦])[\)）]/);
          if (tm) { trainer = tm[1].trim(); stableLocation = tm[2]; }
        }
      }
      sire = l.replace(/^父[：:]/, "").trim();
      if (!sire && idx + 1 < lines.length) { sire = lines[idx + 1].trim(); idx++; }
      idx++; continue;
    }
    if (l.startsWith("母：") || l.startsWith("母:")) {
      dam = l.replace(/^母[：:]/, "").trim();
      if (!dam && idx + 1 < lines.length) { dam = lines[idx + 1].trim(); idx++; }
      idx++; continue;
    }
    if (l.includes("母の父")) {
      bms = l.replace(/^.*?母の父[：:]?/, "").replace(/[\(\)（）]/g, "").trim();
      idx++; continue;
    }

    // Unknown string without numbers is probably jockey if we haven't found it yet
    if (!l.match(/\d/)) {
      const isOwnerKeywords = l.includes("(有)") || l.includes("(株)") || l.includes("レーシング") || l.includes("ファーム") || l.includes("ホールディングス") || l.includes("牧場") || l.includes("クラブ") || l.includes("組合");
      
      // JRA公式PC版では、馬体重の直後に「馬主」「生産者」「調教師」と続く傾向がある
      // すでに馬主が埋まっておらず、前後のフィールド状況から騎手より馬主である可能性が高い場合
      if (isOwnerKeywords || (!owner && horseWeight > 0 && !trainer && lines[idx+1] === "")) {
        if (!owner) owner = l;
        idx++; continue;
      }
      if (isOwnerKeywords && owner && !breeder) {
        breeder = l;
        idx++; continue;
      }
      if (!jockey && !isOwnerKeywords && kinryo > 0 && lines[idx-1] === "") { jockey = l; idx++; continue; }
      if (!trainer && !l.match(/^[栗美][東浦]$/) && !isOwnerKeywords) { trainer = l; idx++; continue; }
    }

    idx++; // Skip unrecognized lines
  }

  const pastRaces: PastRace[] = [];
  while (idx < lines.length && pastRaces.length < 5) {
    const dl = lines[idx] || "";
    const dm = dl.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    if (!dm) { idx++; continue; }

    const prDate = `${dm[1]}-${String(dm[2]).padStart(2,"0")}-${String(dm[3]).padStart(2,"0")}`;
    const dlParts = dl.split(/[\t\s]+/);
    let prVenue = dlParts[dlParts.length - 1]?.trim() || "";
    idx++;
    if (prVenue === dm[0] || prVenue.match(/^\d{4}年/)) {
      prVenue = lines[idx] || ""; idx++;
    }

    const prRaceName = lines[idx] || ""; idx++;
    const prRaceClass = lines[idx] || ""; idx++;

    const rl = lines[idx] || "";
    const rm = rl.match(/(\d+)着/);
    const prResult = rm ? parseInt(rm[1]) : 0;
    let prHeadCount = 0, prFrameNumber = 0;
    const hm = rl.match(/(\d+)頭\s*(\d+)番/);
    if (hm) { prHeadCount = parseInt(hm[1]); prFrameNumber = parseInt(hm[2]); }
    idx++;

    let prPopularity = 0;
    const popM = (lines[idx] || "").match(/(\d+)番人気/);
    if (popM) { prPopularity = parseInt(popM[1]); idx++; }

    const jl = lines[idx] || "";
    let prJockey = "";
    let prKinryo = 0;
    const jm = jl.match(/^(.+?)\s+(\d+\.?\d*)kg/);
    if (jm) {
        prJockey = jm[1].trim().replace(/^[▲△☆◇]/, "");
        prKinryo = parseFloat(jm[2]);
    } else {
        const parts = jl.split(/[\t\s]+/);
        prJockey = parts[0]?.trim().replace(/^[▲△☆◇]/, "") || "";
        const kjmFallback = jl.match(/(\d+\.?\d*)kg/);
        if (kjmFallback) prKinryo = parseFloat(kjmFallback[1]);
    }
    idx++;

    const distL = lines[idx] || "";
    const distM2 = distL.match(/(\d+)(ダ|芝|障)/);
    const prDist = distM2 ? parseInt(distM2[1]) : 0;
    const prSurf: PastRace["surface"] = (distM2?.[2] === "障" || distL.includes("障")) ? "障害" : ((distM2?.[2] === "芝" || distL.includes("芝")) ? "芝" : "ダート");
    idx++;

    const tl = lines[idx] || "";
    const prTime = /\d+:\d+/.test(tl) ? tl.trim() : "";
    if (prTime) idx++;

    while (idx < lines.length && lines[idx] === "") idx++;

    const condCands = ["良","稍重","重","不良"];
    let prCond: PastRace["condition"] = "良";
    if (condCands.includes(lines[idx] || "")) { prCond = lines[idx] as PastRace["condition"]; idx++; }

    if (/^\d{2,3}$/.test(lines[idx] || "")) idx++;

    const wl = lines[idx] || "";
    const wm2 = wl.match(/^(\d+)kg/);
    const prWeight = wm2 ? parseInt(wm2[1]) : 480;
    if (wm2) idx++;

    while (idx < lines.length && lines[idx] === "") idx++;

    let passingPositions = "";
    const posL = lines[idx] || "";
    if (/^\d+(?:[\t\-]\d+)+$/.test(posL)) {
      passingPositions = posL.replace(/\t/g, "-");
      idx++;
    }

    let last3fTime = "";
    const f3l = lines[idx] || "";
    const f3m = f3l.match(/3F\s*(\d+\.\d)/) || f3l.match(/^(\d{2}\.\d)$/);
    if (f3m) { last3fTime = f3m[1]; idx++; }

    let winnerName = "";
    let timeDiff: number | undefined;
    
    let tempIdx = idx;
    while (tempIdx < lines.length && tempIdx < idx + 3) {
      const wn = (lines[tempIdx] || "").trim();
      if (!wn) { tempIdx++; continue; }
      const wnm = wn.match(/^(.+?)\(([-+]?\d+\.?\d*)\)$/) || wn.match(/^(.+?)\(([-+]?\d+)\)$/);
      if (wnm && /[\u3040-\u9FFF\u30A0-\u30FF\uFF00-\uFFEF]/.test(wnm[1])) {
        winnerName = wnm[1].trim();
        timeDiff = parseFloat(wnm[2]);
        idx = tempIdx + 1;
        break;
      }
      tempIdx++;
    }

    while (idx < lines.length && lines[idx] === "") idx++;

    // 出遅れフラグとペース表記の事前スキャン
    let isStumbled = false;
    let halonPace = "";
    
    let scanEnd = idx;
    while (scanEnd < lines.length) {
      const nextLine = lines[scanEnd] || "";
      if (scanEnd > idx && (nextLine.match(/\d{4}年\d{1,2}月\d{1,2}日/) || nextLine.startsWith("枠") || nextLine.includes("調教評価") || nextLine.includes("追切評価"))) {
        break;
      }
      scanEnd++;
    }

    for (let k = idx - 10; k < scanEnd; k++) {
      if (k < 0) continue;
      const scanLine = (lines[k] || "").trim();
      if (scanLine.includes("出遅") || scanLine.includes("ゲート不善")) {
        isStumbled = true;
      }
      const paceM = scanLine.match(/(\d{2}\.\d\s*-\s*\d{2}\.\d)/);
      if (paceM) {
        halonPace = paceM[1].replace(/\s+/g, "");
      }
    }

    if (prDate && prResult) {
      const corner4pos = passingPositions
        ? parseInt(passingPositions.split("-").pop() || "5")
        : 5;
      pastRaces.push({
        date: prDate, venue: prVenue, raceName: prRaceName, raceClass: prRaceClass,
        distance: prDist, surface: prSurf, condition: prCond,
        result: prResult,
        headCount: prHeadCount || undefined,
        frameNumber: prFrameNumber || undefined,
        popularity: prPopularity || undefined,
        jockeyWeight: prKinryo || undefined,
        time: prTime,
        corner4Position: corner4pos,
        cornerOuterCount: 1,
        passingPositions: passingPositions || undefined,
        last3fTime: last3fTime || undefined,
        weight: prWeight,
        jockey: prJockey,
        winnerName: winnerName || undefined,
        timeDiff,
        odds: 0, prize: 0,
        isStumbled: isStumbled || undefined,
        halonPace: halonPace || undefined
      });
    }
  }

  const calculatedStyle = estimateStyle(pastRaces);

  return {
    id: generateId(), number, frame, name, age, gender,
    coatColor,
    weight: horseWeight, weightChange: horseWeightChange,
    jockey: jockey.replace(/\s+/g, " "), jockeyWeight: kinryo,
    trainer, owner, breeder, sire, dam, bms,
    stableLocation: stableLocation as Horse["stableLocation"],
    bloodline: [sire, bms].filter(Boolean).join(" / "),
    style: calculatedStyle, odds, popularity, pastRaces,
    useBlinkers: hasBlinker,
    trainingTime: trainingTime || undefined,
    trainingRating: trainingRating || undefined,
  };
}

// ==========================================
// 楽天競馬出馬表パーサー - フルデータ対応版
// ==========================================
function parseResultString(str: string): [number, number, number, number] | undefined {
  if (!str || !str.match(/^\d+$/)) return undefined;
  if (str.length === 4) {
      return [parseInt(str[0]), parseInt(str[1]), parseInt(str[2]), parseInt(str[3])];
  } else if (str.length === 5) {
      return [parseInt(str[0]), parseInt(str[1]), parseInt(str[2]), parseInt(str.slice(3))];
  } else if (str.length > 5) {
      return [parseInt(str[0]), parseInt(str[1]), parseInt(str[2]), parseInt(str.slice(3))];
  }
  return undefined;
}

export function parseRakutenKeibaText(rawText: string): {
  horses: Horse[]; venue: string; raceNumber: number;
  date: string; distance: number; surface: Race["surface"];
  condition: Race["condition"]; headCount: number; raceName: string;
  startTime?: string; weather?: string;
} {
  const lines = rawText.split("\n").map(l => l.trim());
  let venue = "";
  let raceNumber = 1;
  let date = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();
  let distance = 1400;
  let surface: Race["surface"] = "ダート";
  let condition: Race["condition"] = "良";
  let headCount = 0;
  let raceName = "";
  let startTime = "";
  let weather = "";

  for (let i = 0; i < Math.min(lines.length, 50); i++) {
    const l = lines[i];
    // 日付の抽出 (例: 2026年6月22日 第3回 浦和競馬)
    const dateM = l.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    if (dateM && !l.includes("前日")) {
      date = `${dateM[1]}-${String(dateM[2]).padStart(2,"0")}-${String(dateM[3]).padStart(2,"0")}`;
    }
    // 例: ダ1,300m 天候：曇 ダ：重 発走時刻13:30
    const infoM = l.match(/(ダ|芝|障)?([,\d]+)m.*天候：([^\s]+).*馬場状態：([^\s]+)|(ダ|芝|障)?([,\d]+)m.*天候：([^\s]+).*([ダ芝障])：([^\s]+)/);
    if (infoM) {
      const surfStr = infoM[1] || infoM[5] || infoM[8];
      if (surfStr) surface = surfStr === "障" ? "障害" : (surfStr === "芝" ? "芝" : "ダート");
      const distStr = infoM[2] || infoM[6];
      if (distStr) distance = parseInt(distStr.replace(/,/g, ""));
      const wStr = infoM[3] || infoM[7];
      if (wStr) weather = wStr;
      const cStr = infoM[4] || infoM[9];
      if (cStr) condition = cStr as Race["condition"];
    }
    const timeM = l.match(/発走時刻(\d{2}:\d{2})/);
    if (timeM) startTime = timeM[1];

    // レース名 (埼玉シリーズ開幕賞　Ｃ３六七)
    if (l.includes("賞金 1着")) {
      if (i > 0) raceName = lines[i-1].trim() + (lines[i-2] ? " " + lines[i-2].trim() : "");
    }
    // 競馬場・レース番号
    const headM = l.match(/^(.+?競馬場)\s+(\d+)R/);
    if (headM) {
      venue = headM[1].replace("競馬場", "");
      raceNumber = parseInt(headM[2]);
    }
  }

  const horses: Horse[] = [];
  let lineIndex = 0;
  
  while (lineIndex < lines.length) {
    const line = lines[lineIndex];
    // 1	1	-	ジャングルポケット または 6	-	ビーチパトロール (枠番省略時)
    const startMatch = line.match(/^(\d+)\s+(\d+)\s+([^\s]+)\s+(.+)$/);
    const startMatchMissingWaku = line.match(/^(\d+)\s+([^\s]+)\s+(.+)$/);

    let frame = 0;
    let number = 0;
    let sire = "";
    let matched = false;

    if (startMatch) {
      frame = parseInt(startMatch[1]);
      number = parseInt(startMatch[2]);
      sire = startMatch[4];
      matched = true;
    } else if (startMatchMissingWaku) {
      number = parseInt(startMatchMissingWaku[1]);
      frame = 0; // 枠番は省略されているため0とする
      sire = startMatchMissingWaku[3];
      matched = true;
    }

    if (matched) {
        const name = lines[lineIndex + 1];
        const dam = lines[lineIndex + 2];
        const damSire = lines[lineIndex + 3].replace(/^\(|\)$/g, '');
        const oddsInfo = lines[lineIndex + 4]; // 8.6 （2人気）
        const owner = lines[lineIndex + 6];
        const breeder = lines[lineIndex + 7];
        const sexAge = lines[lineIndex + 8]; // 牝8
        const color = lines[lineIndex + 9];
        const weight = parseFloat(lines[lineIndex + 10]); // 54.0
        const jockey = lines[lineIndex + 11];
        const affiliation = lines[lineIndex + 12].replace(/^（|）$/g, ''); // （船　橋）
        const trainer = lines[lineIndex + 15]; // 平山真
        
        let gender: Horse["gender"] = "牡";
        let age = 3;
        const gm = sexAge.match(/([牡牝セ]|せん)(\d+)/);
        if (gm) {
          gender = (gm[1] === "セ" || gm[1] === "せん") ? "セン" : gm[1] as Horse["gender"];
          age = parseInt(gm[2]);
        }
        
        let odds = 0;
        let popularity = 0;
        const om = oddsInfo.match(/([\d\.]+)\s*（(\d+)人気/);
        if (om) {
          odds = parseFloat(om[1]);
          popularity = parseInt(om[2]);
        }

        let horseWeight = 480;
        let horseWeightChange = 0;
        for (let j = lineIndex + 16; j < Math.min(lineIndex + 25, lines.length); j++) {
            const hwMatch = lines[j].match(/^(\d{3})\s*(\d{3})$/);
            if (hwMatch) {
                horseWeight = parseInt(hwMatch[2]);
            } else if (lines[j].match(/^[+-]\d+|±0$/)) {
                horseWeightChange = parseInt(lines[j].replace('±0', '0'));
            }
        }

        const pastRaces: PastRace[] = [];
        let rIndex = lineIndex + 16;
        while (rIndex < lines.length) {
          if (lines[rIndex] === "過去映像") {
            const prVenueDate = lines[rIndex + 1]; // 浦和 26.05.25
            const prRaceName1 = lines[rIndex + 2]; // Ｃ３七
            const prRaceName2 = lines[rIndex + 3]; // Ｃ３七
            const prCondStr = lines[rIndex + 4]; // 1300左ダ 2人
            const prJockeyWeight = lines[rIndex + 5]; // 岡村健 54.0
            const prTimeDiff = lines[rIndex + 6]; // 1:24.6 (0.3)
            const prPaceWeightNumber = lines[rIndex + 7]; // 39.2 450k 1番
            const prPassing = lines[rIndex + 8]; // 1-1-1-1
            const prWinner = lines[rIndex + 9]; // ニシノテンカ

            if (prVenueDate && prCondStr && prTimeDiff && prPaceWeightNumber && prPassing && prWinner) {
              const vdMatch = prVenueDate.match(/^([^\s]+)\s+(\d{2})\.(\d{2})\.(\d{2})/);
              let pVenue = "", pDate = "";
              if (vdMatch) {
                pVenue = vdMatch[1];
                pDate = `20${vdMatch[2]}-${vdMatch[3]}-${vdMatch[4]}`;
              }

              const condMatch = prCondStr.match(/(\d+)(左|右)?(ダ|芝|障)\s+(\d+)人/);
              let pDist = 0, pSurf: Race["surface"] = "ダート", pPop = 0;
              if (condMatch) {
                pDist = parseInt(condMatch[1]);
                pSurf = condMatch[3] === "障" ? "障害" : (condMatch[3] === "芝" ? "芝" : "ダート");
                pPop = parseInt(condMatch[4]);
              }

              const jwMatch = prJockeyWeight.match(/^(.+?)\s+([\d\.]+)/);
              let pJockey = "", pWeight = 54;
              if (jwMatch) {
                pJockey = jwMatch[1];
                pWeight = parseFloat(jwMatch[2]);
              }

              const tMatch = prTimeDiff.match(/([\d:]+\.\d)\s*\(([-+]?\d+\.\d+)\)/) || prTimeDiff.match(/([\d:]+\.\d)/);
              let pTime = "", pDiff = 0;
              if (tMatch) {
                pTime = tMatch[1];
                pDiff = tMatch[2] ? parseFloat(tMatch[2]) : 0;
              }

              const pwnMatch = prPaceWeightNumber.match(/([\d\.]+)\s+(\d+)k\s+(\d+)番/);
              let p3fStr = "", pHWeight = 0, pNumber = 0;
              if (pwnMatch) {
                p3fStr = pwnMatch[1];
                pHWeight = parseInt(pwnMatch[2]);
                pNumber = parseInt(pwnMatch[3]);
              }

              let pResult = 0;
              const pResultLine = lines[rIndex - 3];
              if (pResultLine && pResultLine.match(/^\d+$/)) {
                 pResult = parseInt(pResultLine);
              }
              
              let pCondition: PastRace["condition"] = "良";
              const pConditionLine = lines[rIndex - 2];
              if (pConditionLine && pConditionLine.match(/^(良|稍重|重|不良|稍|不)$/)) {
                  if (pConditionLine === "稍") pCondition = "稍重";
                  else if (pConditionLine === "不") pCondition = "不良";
                  else pCondition = pConditionLine as PastRace["condition"];
              }
              
              let pHeadCount = 0;
              const pHeadCountLine = lines[rIndex - 1];
              if (pHeadCountLine && pHeadCountLine.match(/^(\d+)頭$/)) {
                  pHeadCount = parseInt(pHeadCountLine.replace('頭', ''));
              }

              pastRaces.push({
                date: pDate,
                venue: pVenue,
                raceName: prRaceName1,
                distance: pDist,
                surface: pSurf,
                condition: pCondition,
                result: pResult,
                headCount: pHeadCount,
                popularity: pPop,
                jockeyWeight: pWeight,
                time: pTime,
                corner4Position: prPassing ? parseInt(prPassing.split('-').pop() || "5") : 5,
                cornerOuterCount: 1,
                passingPositions: prPassing,
                last3fTime: p3fStr,
                weight: pHWeight,
                jockey: pJockey,
                winnerName: prWinner,
                timeDiff: pDiff,
                odds: 0,
                prize: 0,
                raceClass: prRaceName2
              });
            }
            rIndex += 9;
          } else {
             // 次の馬の始まりが見つかったら抜ける
             if (lines[rIndex] && lines[rIndex].match(/^\d+\s+[^\s]+\s+.*$/)) {
                break;
             }
             rIndex++;
          }
        }

        let totalResults, venueResults, distanceResults, courseResults, under1400Results, from1401To1600Results, from1601To1800Results, over1801Results;
        let bestTimes: Record<string, string> = {};
        
        for (let i = lineIndex + 16; i < rIndex; i++) {
            if (lines[i] === "持ち時計") {
                if (i >= 8) {
                    totalResults = parseResultString(lines[i - 8]);
                    venueResults = parseResultString(lines[i - 7]);
                    distanceResults = parseResultString(lines[i - 6]);
                    courseResults = parseResultString(lines[i - 5]);
                    under1400Results = parseResultString(lines[i - 4]);
                    from1401To1600Results = parseResultString(lines[i - 3]);
                    from1601To1800Results = parseResultString(lines[i - 2]);
                    over1801Results = parseResultString(lines[i - 1]);
                }
                
                let j = i + 1;
                let currentDistance: string | null = null;
                while (j < rIndex) {
                    if (lines[j].match(/^\d+$/) || lines[j].match(/^[^\d]+\d+$/)) {
                        currentDistance = lines[j];
                    } else if (lines[j].match(/^[^\d]{1,2}\d{4}[^\s]+$/)) {
                         if (currentDistance) {
                             const timeStrMatch = lines[j].match(/(\d)(\d{2})(\d)/);
                             if (timeStrMatch) {
                                 bestTimes[currentDistance] = `${timeStrMatch[1]}:${timeStrMatch[2]}.${timeStrMatch[3]}`;
                             }
                         }
                    }
                    j++;
                }
                break;
            }
        }

        horses.push({
          id: generateId(),
          number, frame, name, weightChange: horseWeightChange,
          owner, breeder, trainer, sire, dam, bms: damSire, bloodline: sire, gender, age, coatColor: color,
          weight: horseWeight, jockeyWeight: weight, jockey, odds, popularity, pastRaces,
          style: estimateStyle(pastRaces),
          totalResults, venueResults, distanceResults, courseResults, under1400Results, from1401To1600Results, from1601To1800Results, over1801Results,
          bestTimes: Object.keys(bestTimes).length > 0 ? bestTimes : undefined
        });

        lineIndex = rIndex; // 次の馬へ進める
    } else {
      lineIndex++;
    }
  }

  return {
    horses, venue, raceNumber, date, distance, surface, condition,
    headCount: horses.length, raceName,
    startTime: startTime || undefined, weather: weather || undefined
  };
}


export function parseJRAOfficialText(rawText: string): {
  horses: Horse[]; venue: string; raceNumber: number;
  date: string; distance: number; surface: Race["surface"];
  condition: Race["condition"]; headCount: number; raceName: string;
  startTime?: string; scratched: string[]; weightReady: boolean;
} {
  const lines = rawText.normalize("NFC").split("\n").map(l => l.replace(/[\u00a0\u3000]/g, " ").trim()).filter(l => l !== "");
  const isBlockStart = (l: string) => /^枠\s*[1-8]\s*[白黒赤青黄緑橙桃]/.test(l);
  const firstBlock = lines.findIndex(isBlockStart);
  const header = firstBlock < 0 ? lines : lines.slice(0, firstBlock);
  const toIso = (m: RegExpMatchArray) => `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;

  // ---- レース情報 ----
  let date = "", venue = "", raceNumber = 0, distance = 0, raceName = "", startTime = "";
  let surface: Race["surface"] = "ダート";
  header.forEach((line, i) => {
    const d = line.match(/(\d{4})年(\d{1,2})月(\d{1,2})日.*?\d+回\s*([^\d\s]+)\s*\d+日(?:\s*(\d{1,2})レース)?/);
    if (d) {
      date = toIso(d);
      venue = d[4];
      if (d[5]) raceNumber = parseInt(d[5]);
    }
    const t = line.match(/発走時刻[：:]\s*(\d{1,2})時(\d{2})分/);
    if (t) startTime = `${t[1].padStart(2, "0")}:${t[2]}`;
    const c = line.match(/コース[：:]\s*([\d,]+)\s*メートル\s*[（(]([^）)]*)/);
    if (c && !distance) {
      distance = parseInt(c[1].replace(/,/g, ""));
      surface = c[2].includes("障害") ? "障害" : c[2].startsWith("芝") ? "芝" : "ダート";
      // 直前の「Nレース」とコース行の間にレース名がある
      for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
        const n = header[j].match(/^(\d{1,2})レース$/);
        if (!n) continue;
        raceNumber = parseInt(n[1]);
        raceName = header.slice(j + 1, i).find(x => !/^(ウインファイヴ|第\d+回$)/.test(x)) || "";
        break;
      }
    }
  });
  if (!raceName) raceName = header.find(l => /歳未勝利|歳以上|新馬/.test(l)) || "";

  // ---- 過去走（1走分の行を、並び順に頼らず内容で読み分ける） ----
  const DATE = /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s+(.+))?$/;
  const parsePast = (b: string[]): PastRace | null => {
    const d = b[0].match(DATE)!;
    const prVenue = d[4] || b[1] || "";
    const body = b.slice(d[4] ? 1 : 2);
    const at = body.findIndex(l => /^\d+\s*着/.test(l));
    if (at < 0) return null; // 中止・除外・取消
    const find = (re: RegExp) => { for (const l of body.slice(at)) { const m = l.match(re); if (m) return m; } return null; };
    const names = body.slice(0, at);
    const dist = find(/^(\d{3,4})\s*(ダ|芝|障)/);
    // 「騎手 55.0kg」が1行のときと、2行に分かれるときがある
    const kinryoAt = body.findIndex((l, j) => j > at && /^(.*\s)?\d{2}(\.\d)?\s*kg$/.test(l));
    const riderText = kinryoAt < 0 ? "" : /^\d/.test(body[kinryoAt]) ? `${body[kinryoAt - 1]} ${body[kinryoAt]}` : body[kinryoAt];
    const rider = riderText.match(/^(.+?)\s+(\d{2}(?:\.\d)?)\s*kg$/);
    const cond = find(/^(良|稍重|重|不良|稍|不)$/)?.[1];
    // 通過順は馬体重と上がり3Fの間。馬体重の前にある数字（プレレーティング）と混同しない
    const weightAt = body.findIndex((l, j) => j > at && /^\d{3}\s*kg$/.test(l));
    const f3At = body.findIndex(l => /^3F/.test(l));
    const positions = body.slice(weightAt < 0 ? at + 1 : weightAt + 1, f3At < 0 ? undefined : f3At)
      .filter(l => /^\d{1,2}(?:[\s-]+\d{1,2})*$/.test(l)).flatMap(l => l.split(/[\s-]+/)).filter(n => +n >= 1 && +n <= 18).join("-");
    const fin = find(/^(\D.*?)\s*\(([-+]?\d+\.\d)\)$/);
    return {
      date: toIso(d), venue: prVenue,
      raceName: names[0] || "",
      raceClass: names[1] || names[0] || "",
      distance: dist ? parseInt(dist[1]) : 0,
      surface: dist?.[2] === "芝" ? "芝" : dist?.[2] === "障" ? "障害" : "ダート",
      condition: cond === "稍" ? "稍重" : cond === "不" ? "不良" : (cond as PastRace["condition"]) || "良",
      result: parseInt(body[at]),
      headCount: parseInt(find(/(\d+)\s*頭/)?.[1] || "0"),
      popularity: parseInt(find(/(\d+)\s*番人気/)?.[1] || "0"),
      jockey: rider ? rider[1].replace(/^[▲△☆◇★]/, "") : "",
      jockeyWeight: rider ? parseFloat(rider[2]) : 55,
      time: find(/^((?:\d+:)?\d{2}\.\d)$/)?.[1] || "",
      weight: parseInt(find(/^(\d{3})\s*kg$/)?.[1] || "0"),
      passingPositions: positions,
      last3fTime: find(/^3F\s*([\d.]+)/)?.[1] || "",
      winnerName: fin?.[1] || "",
      timeDiff: fin ? parseFloat(fin[2]) : 0,
      odds: 0,
      prize: 0,
    };
  };

  // ---- 出走馬 ----
  const horses: Horse[] = [];
  const scratched: string[] = [];
  let weightReady = true;
  const starts = lines.flatMap((l, i) => (isBlockStart(l) ? [i] : []));
  // 「非当選・非抽選馬情報」以降は出走馬ではない
  const stop = lines.findIndex((l, i) => i > firstBlock && /^非(当選|抽選)/.test(l));
  starts.filter(s => stop < 0 || s < stop).forEach((start, k, list) => {
    const block = lines.slice(start, list[k + 1] ?? (stop < 0 ? lines.length : stop));
    const pastAt = block.findIndex(l => DATE.test(l));
    const own = pastAt < 0 ? block : block.slice(0, pastAt);
    const frame = parseInt(own[0].match(/[1-8]/)![0]);
    let number = parseInt(own[0].replace(/^枠\s*[1-8]\s*[白黒赤青黄緑橙桃]/, "").match(/\d+/)?.[0] || "0");
    let i = 1;
    let useBlinkers = own[0].includes("ブリンカー");
    let isScratched = /取消|除外/.test(own[0]);
    while (i < own.length && /^(\d{1,2}|ブリンカー.*|勝負服の画像|取消|出走取消|除外|競走除外)$/.test(own[i])) {
      if (/^\d+$/.test(own[i])) number = parseInt(own[i]);
      if (own[i].startsWith("ブリンカー")) useBlinkers = true;
      if (/取消|除外/.test(own[i])) isScratched = true;
      i++;
    }
    const name = own[i++] || "";
    const rest = own.slice(i);
    if (rest.some(l => /^(出走取消|競走除外|取消|除外)$/.test(l))) isScratched = true;
    if (!name) return;
    if (isScratched) { scratched.push(name); return; }

    const find = (re: RegExp) => { for (const l of rest) { const m = l.match(re); if (m) return m; } return null; };
    const oddsMatch = find(/^(\d+\.\d)(?:\s*\(\d+番人気\))?$/);
    const weightMatch = find(/^(\d{3})kg(?:\s*\(([-+±]?\d+|初出走|計不)\))?$/);
    if (!weightMatch) weightReady = false;
    const sireAt = rest.findIndex(l => /^父[：:]/.test(l));
    // 血統の直前3行が 馬主・生産者・調教師
    const people = (sireAt < 0 ? [] : rest.slice(0, sireAt))
      .filter(l => !/^(\d+\.\d|\(?\d+番人気\)?|\d{3}kg.*|[-－―]+)(\s*\(\d+番人気\))?$/.test(l)).slice(-3);
    const trainerLine = people[people.length - 1] || "";
    const sexAge = find(/^(牡|牝|セン|せん|セ|騸)\s*(\d+)(?:\/(.+))?$/);
    const ageAt = sexAge ? rest.indexOf(sexAge[0]) : -1;
    const kinryoAt = rest.findIndex((l, j) => j > ageAt && /^\d{2}(\.\d)?\s*kg$/.test(l));
    const dam = find(/^母[：:]\s*([^(（]*)/);
    const pastRaces: PastRace[] = [];
    if (pastAt >= 0) {
      const past = block.slice(pastAt);
      const dates = past.flatMap((l, j) => (DATE.test(l) ? [j] : []));
      dates.forEach((from, j) => {
        const pr = parsePast(past.slice(from, dates[j + 1] ?? past.length));
        if (pr) pastRaces.push(pr);
      });
    }
    const sire = sireAt < 0 ? "" : rest[sireAt].replace(/^父[：:]\s*/, "");
    horses.push({
      id: generateId(),
      number, frame, name,
      gender: sexAge?.[1] === "牡" || sexAge?.[1] === "牝" ? sexAge[1] : sexAge ? "セン" : "牡",
      age: sexAge ? parseInt(sexAge[2]) : 0,
      coatColor: sexAge?.[3] || "",
      // 当日の馬体重が未発表なら前走の値
      weight: weightMatch ? parseInt(weightMatch[1]) : pastRaces[0]?.weight || 480,
      weightChange: parseInt((weightMatch?.[2] || "0").replace("±", "")) || 0,
      jockey: (kinryoAt < 0 ? "" : rest[kinryoAt + 1] || "").replace(/^[▲△☆◇★]\s*/, ""),
      jockeyWeight: kinryoAt < 0 ? 55 : parseFloat(rest[kinryoAt]),
      trainer: trainerLine.replace(/\s*[（(][^）)]*[）)]$/, ""),
      stableLocation: trainerLine.match(/[（(]([^）)]*)[）)]$/)?.[1],
      owner: people.length === 3 ? people[0] : "",
      breeder: people.length === 3 ? people[1] : "",
      sire,
      dam: dam ? dam[1].trim() : "",
      bms: find(/母の父[：:]\s*([^)）]*)/)?.[1].trim() || "",
      bloodline: sire,
      odds: oddsMatch ? parseFloat(oddsMatch[1]) : undefined,
      popularity: parseInt(find(/(\d+)番人気/)?.[1] || "0") || undefined,
      useBlinkers: useBlinkers || undefined,
      style: estimateStyle(pastRaces),
      pastRaces,
    });
  });

  return {
    date, venue, raceNumber, distance, surface, condition: "良", headCount: horses.length, raceName,
    startTime: startTime || undefined, horses, scratched, weightReady,
  };
}

export function parseRakutenKeibaResultText(rawText: string): { race: Partial<Race>, result: RaceResult } {
  const lines = rawText.split('\n').map(l => l.trim()).filter(l => l !== '');
  
  const race: Partial<Race> = {
      date: "",
      venue: "",
      raceNumber: 0,
      distance: 0,
      surface: "ダート",
      condition: "良",
      raceName: ""
  };
  
  const result: RaceResult = {
      raceId: "",
      result: [],
      lapTimes: [],
      last4fTime: "",
      last3fTime: "",
      cornerPassings: []
  };

  for (let i = 0; i < Math.min(lines.length, 60); i++) {
      const line = lines[i];
      const vrMatch = line.match(/^(.+)競馬場\s+(\d+)R/);
      if (vrMatch && !race.venue) {
          race.venue = vrMatch[1];
          race.raceNumber = parseInt(vrMatch[2]);
      }
      
      const dateMatch = line.match(/^(\d{4}年\d{1,2}月\d{1,2}日)/);
      if (dateMatch) {
          race.date = dateMatch[1].replace(/年|月/g, '-').replace('日', '');
      }
      
      const distMatch = line.match(/^(ダ|芝)(\d{1,3}(?:,\d{3})?)m/);
      if (distMatch) {
          race.surface = distMatch[1] === "ダ" ? "ダート" : "芝";
          race.distance = parseInt(distMatch[2].replace(',', ''));
      }
      const condMatch = line.match(/(ダ|芝)：(良|稍重|重|不良)/);
      if (condMatch) {
          race.condition = condMatch[2] as Race["condition"];
      }
  }
  
  result.raceId = `${race.date}_${race.venue}_${race.raceNumber}`;
  
  let inResultBlock = false;
  let inTimeBlock = false;
  let inCornerBlock = false;
  
  for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      
      if (line === "■全着順") {
          inResultBlock = true;
          while (i + 1 < lines.length && !lines[i + 1].match(/^\d+\s+\d+\s+\d+/)) {
              i++;
          }
          continue;
      }
      if (line === "■タイム") {
          inResultBlock = false;
          inTimeBlock = true;
          continue;
      }
      if (line === "■コーナー通過順位") {
          inTimeBlock = false;
          inCornerBlock = true;
          continue;
      }
      if (line === "■払戻金") {
          inCornerBlock = false;
          break; 
      }
      
      if (inResultBlock) {
          const rowMatch = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s+([牡牝セセン]\d+\s*\/[^	\s]+)\s+([\d.]+)\s+(\d+)/);
          if (rowMatch) {
              const rank = parseInt(rowMatch[1]);
              const frame = parseInt(rowMatch[2]);
              const number = parseInt(rowMatch[3]);
              const name = rowMatch[4];
              const weight = parseInt(rowMatch[7]);
              
              i++;
              const line2 = lines[i];
              let weightChange = 0;
              let jockey = "";
              if (line2) {
                  const pMatch = line2.match(/^([-+±]?\d+)\s+(.+)$/);
                  if (pMatch) {
                      weightChange = pMatch[1] === "±0" ? 0 : parseInt(pMatch[1]);
                      jockey = pMatch[2].trim();
                  }
              }
              
              i++;
              const line3 = lines[i];
              let time = "", margin = "", last3f = "", trainer = "", popularity = 0;
              if (line3) {
                  const parts = line3.split('\t').map(p => p.trim());
                  if (parts.length >= 6) {
                      time = parts[1];
                      margin = parts[2];
                      last3f = parts[3];
                      trainer = parts[4];
                      popularity = parseInt(parts[5]);
                  } else {
                      const m3 = line3.match(/\)\s+([\d:.]+)\s*(.*?)\s+([\d.]+)\s+(.+?)\s+(\d+)$/);
                      if (m3) {
                          time = m3[1]; margin = m3[2]; last3f = m3[3]; trainer = m3[4]; popularity = parseInt(m3[5]);
                      }
                  }
              }
              
              result.result.push({
                  rank,
                  horseNumber: number,
                  horseName: name,
                  time,
                  margin,
                  last3f,
                  trainer,
                  popularity,
                  weight,
                  weightChange,
                  jockey,
                  odds: 0,
                  prize: 0
              });
          }
      }
      
      if (inTimeBlock) {
          if (line.startsWith("ハロンタイム")) {
              const lapsStr = line.replace("ハロンタイム", "").trim();
              result.lapTimes = lapsStr.split('-').map(s => s.trim());
          }
          if (line.startsWith("上がり")) {
              const agariStr = line.replace("上がり", "").trim();
              const m4f = agariStr.match(/4F\s+([\d.]+)/);
              if (m4f) result.last4fTime = m4f[1];
              const m3f = agariStr.match(/3F\s+([\d.]+)/);
              if (m3f) result.last3fTime = m3f[1];
          }
      }
      
      if (inCornerBlock) {
          if (line.match(/^[１-４](角|コーナー)/)) {
              result.cornerPassings?.push(line.replace(/^[１-４](角|コーナー)\s*/, '').trim());
          }
      }
  }
  
  return { race, result };
}

// ==========================================
// JRA公式レース結果パーサー
// ==========================================
export function parseJRAOfficialResultText(rawText: string): {
  results: {
    rank: number;
    horseNumber: number;
    horseName: string;
    time: string;
    odds: number;
    prize: number;
    passing?: string;
    margin?: string;
    jockey?: string;
    jockeyWeight?: number;
    weight?: number;
    weightChange?: number;
    trainer?: string;
    popularity?: number;
    belonging?: string;
  }[];
  lapTimes: string[];
  last4fTime: string;
  last3fTime: string;
  cornerPassings: string[];
  refunds: RaceResult["refunds"];
  winnerProfile: RaceResult["winnerProfile"];
  incidents: string;
} {
  const lines = rawText.split('\n').map(l => l.trim()).filter(l => l !== '');

  const results: {
    rank: number; horseNumber: number; horseName: string; time: string;
    odds: number; prize: number; passing?: string; margin?: string;
    jockey?: string; jockeyWeight?: number; weight?: number; weightChange?: number;
    trainer?: string; popularity?: number; belonging?: string;
  }[] = [];
  let lapTimes: string[] = [];
  let last4fTime = "";
  let last3fTime = "";
  const cornerPassings: string[] = [];
  let winnerProfile: RaceResult["winnerProfile"] | undefined;
  let incidents = "";

  // 払戻金
  const refunds: RaceResult["refunds"] = {};

  // --- 着順結果のパース ---
  // JRA公式形式: 着順行は "1\t枠4青\t5\tディベルティスマン\t牡4\t60.0\t伴 啓太\t3:00.2\t\t" のようなパターン
  // または改行で分かれている場合もあるので、着順番号→枠→馬番→馬名→性齢→斤量→騎手→タイム→着差→通過順→平均1F→馬体重→調教師→人気 の順
  
  // まず、着順データブロックを見つける
  let resultBlockStartIdx = -1;
  let resultBlockEndIdx = -1;
  
  for (let i = 0; i < lines.length; i++) {
    // "1\t枠" or just starts with rank number followed by 枠
    if (/^1\s+枠\d/.test(lines[i]) || (lines[i] === '1' && i + 1 < lines.length && /^枠\d/.test(lines[i + 1]))) {
      resultBlockStartIdx = i;
      break;
    }
  }

  if (resultBlockStartIdx >= 0) {
    // JRA公式の結果テキストをパース
    // 各馬のデータは連続した行として出現する
    let i = resultBlockStartIdx;
    
    while (i < lines.length) {
      const line = lines[i];
      
      // 着順行の開始を検出: 数字 or "中止" or "取消" or "除外" or "失格"
      const rankMatch = line.match(/^(\d+)\s+枠(\d)/) || 
                        (line.match(/^(\d+)$/) && i + 1 < lines.length && /^枠\d/.test(lines[i + 1]) ? line.match(/^(\d+)$/) : null);
      const cancelMatch = line.match(/^(中止|取消|除外|失格)\s+枠(\d)/) ||
                          (line.match(/^(中止|取消|除外|失格)$/) && i + 1 < lines.length && /^枠\d/.test(lines[i + 1]) ? line.match(/^(中止|取消|除外|失格)$/) : null);
      
      if (!rankMatch && !cancelMatch) {
        // タイム・コーナー・払戻金ブロックに到達したら終了
        if (line.includes('タイム') && line.includes('上り') || 
            line.includes('払戻金') || 
            line.includes('コーナー通過順位') ||
            line === 'タイム') {
          resultBlockEndIdx = i;
          break;
        }
        i++;
        continue;
      }
      
      const rank = rankMatch ? parseInt(rankMatch[1]) : 0; // 0 = 中止/取消等
      const statusText = cancelMatch ? cancelMatch[1] : "";
      
      // この着順の馬のデータを収集
      // 行をまとめて読む
      const horseDataLines: string[] = [];
      let j = i;
      // 次の着順行 or セクション変更まで行を集める
      const maxCollect = 20; // 安全策
      let collected = 0;
      while (j < lines.length && collected < maxCollect) {
        horseDataLines.push(lines[j]);
        j++;
        collected++;
        // 次の行が新しい着順行かチェック
        if (j < lines.length) {
          const nextLine = lines[j];
          if (/^\d+\s+枠\d/.test(nextLine) || /^(中止|取消|除外|失格)\s+枠\d/.test(nextLine)) break;
          if (/^\d+$/.test(nextLine) && j + 1 < lines.length && /^枠\d/.test(lines[j + 1])) break;
          if (/^(中止|取消|除外|失格)$/.test(nextLine) && j + 1 < lines.length && /^枠\d/.test(lines[j + 1])) break;
          if (nextLine === 'タイム' || nextLine.includes('払戻金') || nextLine.includes('コーナー通過順位')) break;
          if (nextLine.match(/^タイム$/) || nextLine.match(/^上り/)) break;
        }
      }
      
      // horseDataLines を結合してパース
      const combined = horseDataLines.join('\t');
      const parts = combined.split(/[\t]+/).map(s => s.trim()).filter(s => s !== '');
      
      // パーツから各フィールドを抽出
      let horseNumber = 0;
      let horseName = "";
      let time = "";
      let margin = "";
      let passing = "";
      let weight = 0;
      let weightChange = 0;
      let jockey = "";
      let jockeyWeight = 0;
      let trainer = "";
      let popularity = 0;
      
      // 馬番を探す: 枠の次
      for (let p = 0; p < parts.length; p++) {
        const framePart = parts[p].match(/^枠(\d)[白黒赤青黄緑橙桃]?$/);
        if (framePart && p + 1 < parts.length) {
          const numPart = parseInt(parts[p + 1]);
          if (!isNaN(numPart) && numPart >= 1 && numPart <= 18) {
            horseNumber = numPart;
            // 馬名は次
            if (p + 2 < parts.length) {
              horseName = parts[p + 2].replace(/ブリンカー着用/g, '').trim();
            }
            break;
          }
        }
      }
      
      // 性齢を探してそこから騎手等を特定
      for (let p = 0; p < parts.length; p++) {
        const gaMatch = parts[p].match(/^([牡牝セ]|せん)\d+$/);
        if (gaMatch) {
          // p+1 = 斤量, p+2 = 騎手
          if (p + 1 < parts.length) {
            const kw = parseFloat(parts[p + 1]);
            if (!isNaN(kw) && kw >= 40 && kw <= 70) jockeyWeight = kw;
          }
          if (p + 2 < parts.length) {
            // 騎手名（▲△等の減量マーク含む）
            jockey = parts[p + 2].replace(/^[▲△☆◇]/, '').trim();
          }
          break;
        }
      }

      // タイム、着差、オッズ、人気の抽出
      let p_time = -1;
      let p_weight = -1;
      for (let p = 0; p < parts.length; p++) {
        if (parts[p].match(/^\d+:\d+\.\d+$/)) { p_time = p; break; }
      }
      for (let p = 0; p < parts.length; p++) {
        if (parts[p].match(/^(\d{3,4})\(([+-]?\d+|初出走)\)$/)) { p_weight = p; break; }
      }

      if (p_time !== -1 && p_weight !== -1 && p_time < p_weight) {
        time = parts[p_time];
        const betweens = parts.slice(p_time + 1, p_weight);
        // betweens は [着差, 単勝オッズ, 人気] または [単勝オッズ, 人気]
        if (betweens.length === 3) {
          margin = betweens[0];
          popularity = parseInt(betweens[2]);
        } else if (betweens.length === 2) {
          margin = "";
          popularity = parseInt(betweens[1]);
        } else if (betweens.length > 3) {
          margin = betweens.slice(0, betweens.length - 2).join(' ');
          popularity = parseInt(betweens[betweens.length - 1]);
        }
      }
      
      // 通過順位: "X X X X" のようなスペース区切り4数字パターン
      for (let p = 0; p < parts.length; p++) {
        if (parts[p].match(/^\d+\s+\d+\s+\d+\s+\d+$/)) {
          passing = parts[p].replace(/\s+/g, '-');
          break;
        }
        // 各数字が別パートの場合も
        if (parts[p].match(/^\d{1,2}$/) && p + 3 < parts.length &&
            parts[p+1].match(/^\d{1,2}$/) && parts[p+2].match(/^\d{1,2}$/) && parts[p+3].match(/^\d{1,2}$/)) {
          // コーナー通過順位っぽいか確認（連続した1-2桁の数字4つ）
          const nums = [parseInt(parts[p]), parseInt(parts[p+1]), parseInt(parts[p+2]), parseInt(parts[p+3])];
          if (nums.every(n => n >= 1 && n <= 18)) {
            passing = nums.join('-');
            break;
          }
        }
      }
      
      // 馬体重: "XXX(+Y)" or "XXX(-Y)" or "XXX(0)" or "XXX(初出走)"
      for (let p = 0; p < parts.length; p++) {
        const wm = parts[p].match(/^(\d{3,4})\(([+-]?\d+|初出走)\)$/);
        if (wm) {
          weight = parseInt(wm[1]);
          weightChange = wm[2] === '初出走' ? 0 : parseInt(wm[2]);
          break;
        }
      }
      
      // 調教師名: 馬体重の次
      for (let p = 0; p < parts.length; p++) {
        if (parts[p].match(/^\d{3,4}\([+-]?\d+|初出走\)$/)) {
          if (p + 1 < parts.length && parts[p + 1].match(/[ぁ-んァ-ヶ一-龥]/)) {
            trainer = parts[p + 1];
          }
          break;
        }
      }
      
      if (horseNumber > 0) {
        results.push({
          rank: rank || 99, // 中止等は99扱い
          horseNumber,
          horseName,
          time,
          odds: 0,
          prize: 0,
          passing,
          margin: margin || (statusText || undefined),
          jockey,
          jockeyWeight,
          weight,
          weightChange,
          trainer,
          popularity,
        });
      }
      
      i = j;
    }
  }

  // --- 払戻金のパース ---
  let inRefundBlock = false;
  let currentRefundType = "";
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    if (line === '払戻金') {
      inRefundBlock = true;
      continue;
    }
    
    if (inRefundBlock) {
      // 払戻金セクション終了判定
      if (line.includes('勝馬投票に的中') || line === '・' || line.includes('勝馬の紹介') || line.includes('競走中の出来事')) {
        if (line.includes('勝馬の紹介') || line.includes('競走中の出来事')) {
          inRefundBlock = false;
          // don't increment i, let the next section parse it
          i--;
        }
        continue;
      }
      
      // 券種名の検出
      if (line === '単勝') { currentRefundType = 'win'; continue; }
      if (line === '複勝') { currentRefundType = 'place'; continue; }
      if (line === '枠連') { currentRefundType = 'bracketQuinella'; continue; }
      if (line === 'ワイド') { currentRefundType = 'wide'; continue; }
      if (line === '馬連') { currentRefundType = 'quinella'; continue; }
      if (line === '馬単') { currentRefundType = 'exacta'; continue; }
      if (line === '3連複') { currentRefundType = 'trio'; continue; }
      if (line === '3連単') { currentRefundType = 'trifecta'; continue; }
      
      // 払戻データ行: "5\t540円\t4番人気" or "5-10\t24,200円\t46番人気"
      // または別行: 馬番行 → 金額行 → 人気行
      const payoutMatch = line.match(/^([\d-]+)\s+([\d,]+)円\s+(\d+)番人気$/);
      if (payoutMatch && currentRefundType) {
        const combo = payoutMatch[1];
        const payout = parseInt(payoutMatch[2].replace(/,/g, ''));
        const pop = parseInt(payoutMatch[3]);
        
        const entry = currentRefundType === 'win' || currentRefundType === 'place'
          ? { horse: combo, payout, popularity: pop }
          : { combination: combo, payout, popularity: pop };
        
        if (!refunds[currentRefundType as keyof typeof refunds]) {
          (refunds as Record<string, unknown[]>)[currentRefundType] = [];
        }
        (refunds[currentRefundType as keyof typeof refunds] as unknown[]).push(entry);
        continue;
      }
      
      // 馬番/組み合わせだけの行
      if (/^[\d-]+$/.test(line) && currentRefundType) {
        // 次の行が金額の可能性
        if (i + 1 < lines.length) {
          const nextLine = lines[i + 1];
          const amountMatch = nextLine.match(/^([\d,]+)円\s+(\d+)番人気$/);
          if (amountMatch) {
            const combo = line;
            const payout = parseInt(amountMatch[1].replace(/,/g, ''));
            const pop = parseInt(amountMatch[2]);
            
            const entry = currentRefundType === 'win' || currentRefundType === 'place'
              ? { horse: combo, payout, popularity: pop }
              : { combination: combo, payout, popularity: pop };
            
            if (!refunds[currentRefundType as keyof typeof refunds]) {
              (refunds as Record<string, unknown[]>)[currentRefundType] = [];
            }
            (refunds[currentRefundType as keyof typeof refunds] as unknown[]).push(entry);
            i++; // skip the amount line
            continue;
          }
        }
      }
    }
  }

  // --- 単勝オッズを結果に反映 ---
  if (refunds.win && refunds.win.length > 0) {
    const winEntry = refunds.win[0];
    const winHorseNum = parseInt(winEntry.horse);
    const r1 = results.find(r => r.horseNumber === winHorseNum);
    if (r1) {
      r1.odds = winEntry.payout / 100; // 100円あたりの払戻 → オッズ
    }
  }

  // --- タイム・上がりのパース ---
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    // "上り\t1マイル 1分 44秒 2　4F 50.8 - 3F 37.2" のようなパターン
    if (line === '上り' || line.startsWith('上り')) {
      // 同じ行か次の行にデータ
      const dataLine = line === '上り' ? (lines[i + 1] || '') : line.replace(/^上り\s*/, '');
      
      const f4Match = dataLine.match(/4F\s*([\d.]+)/);
      if (f4Match) last4fTime = f4Match[1];
      
      const f3Match = dataLine.match(/3F\s*([\d.]+)/);
      if (f3Match) last3fTime = f3Match[1];
      
      if (line === '上り') i++;
    }
    
    // ラップタイム抽出はここでは行わない（JRA公式にはハロンタイム個別は少ない）
  }

  // --- コーナー通過順位のパース ---
  let inCornerBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    if (line === 'コーナー通過順位') {
      inCornerBlock = true;
      continue;
    }
    
    if (inCornerBlock) {
      // "1コーナー\t1,4(14,10)-5-9-(8,6)-12-2-3-7" のようなパターン
      const cornerMatch = line.match(/^(\d)コーナー(?:\(.*?\))?\s*(.+)$/);
      if (cornerMatch) {
        cornerPassings.push(`${cornerMatch[1]}角: ${cornerMatch[2]}`);
        continue;
      }
      // 払戻金セクション等に到達したら終了
      if (line === '払戻金' || line.includes('着順') || !line.match(/[\d(,)\-=*]/)) {
        inCornerBlock = false;
      }
    }
  }

  // --- 勝馬の紹介パース ---
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    if (line === '勝馬の紹介') {
      // 次の行: "ディベルティスマン 2022年2月14日生牡4"
      if (i + 1 < lines.length) {
        const profileLine = lines[i + 1];
        const profileMatch = profileLine.match(/^(.+?)\s+(\d{4})年(\d{1,2})月(\d{1,2})日生/);
        const horseName = profileMatch ? profileMatch[1] : profileLine.split(/\s+/)[0] || "";
        const birthDate = profileMatch ? `${profileMatch[2]}年${profileMatch[3]}月${profileMatch[4]}日` : "";
        
        let sire = "", dam = "", owner = "", breeder = "";
        
        // 次の行: "父：キズナ母：レディオブキャメロット"
        if (i + 2 < lines.length) {
          const pedigreeLineRaw = lines[i + 2];
          const sireMatch = pedigreeLineRaw.match(/父[：:](.+?)(?:母[：:]|$)/);
          if (sireMatch) sire = sireMatch[1].trim();
          const damMatch = pedigreeLineRaw.match(/母[：:](.+?)$/);
          if (damMatch) dam = damMatch[1].trim();
        }
        
        // "馬主：堂守 貴志生産牧場：タイヘイ牧場"
        if (i + 3 < lines.length) {
          const ownerLine = lines[i + 3];
          const ownerMatch = ownerLine.match(/馬主[：:](.+?)(?:生産牧場[：:]|$)/);
          if (ownerMatch) owner = ownerMatch[1].trim();
          const breederMatch = ownerLine.match(/生産牧場[：:](.+?)$/);
          if (breederMatch) breeder = breederMatch[1].trim();
        }
        
        winnerProfile = { horseName, birthDate, sire, dam, owner, breeder };
      }
      break;
    }
  }

  // --- 競走中の出来事等パース ---
  let inIncidentsBlock = false;
  const incidentLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    if (line === '競走中の出来事等') {
      inIncidentsBlock = true;
      continue;
    }
    
    if (inIncidentsBlock) {
      // 終了条件: 次のセクション
      if (line.includes('開催選択へ戻る') || line.includes('レース選択へ戻る') || line.includes('印刷用ページ') || line.match(/^\d+レース/)) {
        break;
      }
      if (line !== '・' && line.trim()) {
        incidentLines.push(line);
      }
    }
  }
  incidents = incidentLines.join('\n');

  return {
    results,
    lapTimes,
    last4fTime,
    last3fTime,
    cornerPassings,
    refunds: Object.keys(refunds).length > 0 ? refunds : undefined,
    winnerProfile,
    incidents,
  };
}

// ==========================================
// 楽天競馬 競走成績パーサー（ResultInput用）
// ==========================================
export function parseRakutenResultForResultInput(rawText: string): {
  results: {
    rank: number;
    horseNumber: number;
    horseName: string;
    time: string;
    odds: number;
    prize: number;
    passing?: string;
    margin?: string;
    jockey?: string;
    jockeyWeight?: number;
    weight?: number;
    weightChange?: number;
    trainer?: string;
    popularity?: number;
    belonging?: string;
  }[];
  lapTimes: string[];
  last4fTime: string;
  last3fTime: string;
  cornerPassings: string[];
  refunds: RaceResult["refunds"];
  winnerProfile: RaceResult["winnerProfile"];
  incidents: string;
} {
  const lines = rawText.split('\n').map(l => l.trim()).filter(l => l !== '');

  const results: {
    rank: number; horseNumber: number; horseName: string; time: string;
    odds: number; prize: number; passing?: string; margin?: string;
    jockey?: string; jockeyWeight?: number; weight?: number; weightChange?: number;
    trainer?: string; popularity?: number; belonging?: string;
  }[] = [];
  let lapTimes: string[] = [];
  let last4fTime = "";
  let last3fTime = "";
  const cornerPassings: string[] = [];
  const refunds: RaceResult["refunds"] = {};
  let incidents = "";

  // --- 着順結果のパース ---
  let inResultBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line === "■全着順") {
      inResultBlock = true;
      // ヘッダー行をスキップ
      while (i + 1 < lines.length && !lines[i + 1].match(/^\d+\s+\d+\s+\d+/)) {
        i++;
      }
      continue;
    }
    if (line === "■タイム" || line === "■払戻金" || line === "■コーナー通過順位") {
      inResultBlock = false;
    }

    if (inResultBlock) {
      // 着順行: "1\t3\t3\tサダノブラボー\t牡8 /栗毛\t630\t1018"
      const rowMatch = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s+([牡牝セセン]+\d+\s*\/[^\t\s]+)\s+([\d.]+)\s+(\d+)/);
      if (rowMatch) {
        const rank = parseInt(rowMatch[1]);
        const number = parseInt(rowMatch[3]);
        const name = rowMatch[4].trim();
        const jockeyWeightVal = parseFloat(rowMatch[6]);
        const weight = parseInt(rowMatch[7]);

        // 次行: 増減 + 騎手
        i++;
        let weightChange = 0;
        let jockey = "";
        let belonging = "";
        if (i < lines.length) {
          const line2 = lines[i];
          const pMatch = line2.match(/^([+-±]?\d+)\s+(.+)$/);
          if (pMatch) {
            weightChange = pMatch[1] === "±0" ? 0 : parseInt(pMatch[1].replace("±", ""));
            const jockeyRaw = pMatch[2].trim();
            // "松本秀\n(ばんえい)" のようにカッコ内が所属
            const jbMatch = jockeyRaw.match(/^(.+?)\s*[（\(](.+?)[）\)]$/);
            if (jbMatch) {
              jockey = jbMatch[1].replace(/^[▲△☆◇]/, '').trim();
              belonging = jbMatch[2].trim();
            } else {
              jockey = jockeyRaw.replace(/^[▲△☆◇]/, '').trim();
            }
          }
        }

        // 次行: タイム・着差・上がり・調教師・人気
        // "(ばんえい)\t1:39.0\t\t-\t大橋和\t9"
        i++;
        let time = "", margin = "", last3f = "", trainer = "";
        let popularity = 0;
        if (i < lines.length) {
          const line3 = lines[i];
          // 所属行の場合スキップ
          if (line3.match(/^\(.*\)$/)) {
            belonging = line3.replace(/[（\(）\)]/g, '').trim();
            i++;
          }
        }
        if (i < lines.length) {
          const line3 = lines[i];
          // タブ区切り: "(ばんえい)\t1:39.0\t\t-\t大橋和\t9"
          const parts = line3.split('\t').map(p => p.trim());
          if (parts.length >= 4) {
            // 所属が先頭にある場合を考慮
            let startIdx = 0;
            if (parts[0].match(/^\(.*\)$/) || parts[0].match(/^（.*）$/)) {
              belonging = parts[0].replace(/[（\(）\)]/g, '').trim();
              startIdx = 1;
            }
            // タイムを探す
            for (let p = startIdx; p < parts.length; p++) {
              if (parts[p].match(/^\d+:\d+\.\d+$/)) {
                time = parts[p];
                // 着差
                if (p + 1 < parts.length && parts[p + 1] && parts[p + 1] !== '-') {
                  margin = parts[p + 1];
                }
                break;
              }
            }
            // 調教師: 後ろから2番目
            if (parts.length >= 2) {
              const lastPart = parts[parts.length - 1];
              const secondLast = parts[parts.length - 2];
              if (/^\d+$/.test(lastPart)) {
                popularity = parseInt(lastPart);
                if (secondLast && /[ぁ-んァ-ヶ一-龥]/.test(secondLast) && secondLast !== '-') {
                  trainer = secondLast;
                }
              }
            }
          } else {
            // スペース区切りのフォールバック
            const m3 = line3.match(/(\d+:\d+\.\d+)\s*(.*?)\s+(-|[\d.]+)\s+(.+?)\s+(\d+)$/);
            if (m3) {
              time = m3[1]; margin = m3[2]; last3f = m3[3]; trainer = m3[4]; popularity = parseInt(m3[5]);
            }
          }
        }

        results.push({
          rank,
          horseNumber: number,
          horseName: name,
          time,
          odds: 0,
          prize: 0,
          passing: undefined,
          margin: margin || undefined,
          jockey,
          jockeyWeight: jockeyWeightVal,
          weight,
          weightChange,
          trainer,
          popularity,
          belonging,
        });
      }
    }
  }

  // --- 払戻金のパース ---
  // 楽天形式: "単勝\t3\t3,850 円\t9番人気\t馬単\t3-7\t51,450 円\t75番人気"
  // または: "■払戻金" の後に各行
  let inPayBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line === "■払戻金") {
      inPayBlock = true;
      continue;
    }

    if (inPayBlock) {
      if (line.startsWith("備考") || line.startsWith("■") || line.includes("本日の発売情報")) {
        break;
      }

      // 1行に複数券種: "単勝\t3\t3,850 円\t9番人気\t馬単\t3-7\t51,450 円\t75番人気"
      const parts = line.split('\t').map(p => p.trim()).filter(p => p !== '');

      // パーツを左から解析
      let pi = 0;
      while (pi < parts.length) {
        const typeName = parts[pi];
        let refundType = '';
        if (typeName === '単勝') refundType = 'win';
        else if (typeName === '複勝') refundType = 'place';
        else if (typeName === '枠複') refundType = 'bracketQuinella';
        else if (typeName === '枠単') refundType = 'bracketExacta';
        else if (typeName === 'ワイド') refundType = 'wide';
        else if (typeName === '馬複') refundType = 'quinella';
        else if (typeName === '馬単') refundType = 'exacta';
        else if (typeName === '三連複') refundType = 'trio';
        else if (typeName === '三連単') refundType = 'trifecta';
        else { pi++; continue; }

        pi++; // 券種名の次

        // 複数エントリ（複勝・ワイドは複数行分が改行で来る）
        while (pi < parts.length) {
          const combo = parts[pi];
          if (!combo || combo === '-') { pi++; break; }
          // 次の券種名にぶつかったら終了
          if (['単勝','複勝','枠複','枠単','ワイド','馬複','馬単','三連複','三連単'].includes(combo)) break;

          pi++;
          if (pi >= parts.length) break;
          const amountStr = parts[pi];
          const amountMatch = amountStr?.match(/([\d,]+)\s*円/);
          if (!amountMatch) break;
          const payout = parseInt(amountMatch[1].replace(/,/g, ''));

          pi++;
          let pop = 0;
          if (pi < parts.length) {
            const popMatch = parts[pi]?.match(/(\d+)番人気/);
            if (popMatch) {
              pop = parseInt(popMatch[1]);
              pi++;
            }
          }

          if (refundType && payout > 0) {
            const entry = (refundType === 'win' || refundType === 'place')
              ? { horse: combo, payout, popularity: pop }
              : { combination: combo, payout, popularity: pop };

            if (!refunds[refundType as keyof typeof refunds]) {
              (refunds as Record<string, unknown[]>)[refundType] = [];
            }
            (refunds[refundType as keyof typeof refunds] as unknown[]).push(entry);
          }

          // 複勝・ワイドは改行で複数エントリが続く場合
          // 次のパーツが馬番(数字orハイフン区切り)なら続行、券種名なら終了
          if (pi < parts.length && ['単勝','複勝','枠複','枠単','ワイド','馬複','馬単','三連複','三連単'].includes(parts[pi])) {
            break;
          }
        }
      }
    }
  }

  // --- 単勝オッズを結果に反映 ---
  if (refunds.win && refunds.win.length > 0) {
    const winEntry = refunds.win[0];
    const winHorseNum = parseInt(winEntry.horse);
    const r1 = results.find(r => r.horseNumber === winHorseNum);
    if (r1) {
      r1.odds = winEntry.payout / 100;
    }
  }

  // --- タイム・上がり ---
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("ハロンタイム")) {
      const lapsStr = line.replace("ハロンタイム", "").trim();
      lapTimes = lapsStr.split('-').map(s => s.trim()).filter(s => s);
    }
    if (line.startsWith("上がり") || line.includes("上がり")) {
      const m4f = line.match(/4F\s*([\d.]+)/);
      if (m4f) last4fTime = m4f[1];
      const m3f = line.match(/3F\s*([\d.]+)/);
      if (m3f) last3fTime = m3f[1];
    }
  }

  // --- コーナー通過順位 ---
  let inCornerBlock = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === "■コーナー通過順位") {
      inCornerBlock = true; continue;
    }
    if (inCornerBlock) {
      if (lines[i].startsWith("■") || lines[i].includes("払戻金")) break;
      if (lines[i].match(/^[１-４1-4](角|コーナー)/)) {
        cornerPassings.push(lines[i]);
      }
    }
  }

  return {
    results,
    lapTimes,
    last4fTime,
    last3fTime,
    cornerPassings,
    refunds: Object.keys(refunds).length > 0 ? refunds : undefined,
    winnerProfile: undefined,
    incidents,
  };
}
