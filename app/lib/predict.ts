// レースの予想（画面共通の入口）
//   機械学習の3着以内確率で順位を決め、ルール採点のタグと点数は参考として付ける
//   モデルのない競馬場（帯広など）だけ、ルール採点で順位を決める
import { LearningPatch, MasterData, Prediction, Race } from "../types";
import { calculateTsuchiyaScore, sortPredictions } from "./engine";
import { hasModel, top3Probabilities, winValues } from "./raceModel";

/** 順位順の予想を返す。オッズが未発表のときは空 */
export function predictRace(race: Race, patches: LearningPatch[], masterData: MasterData): Prediction[] {
  if (!hasModel(race)) {
    return sortPredictions(race.horses.map(h => calculateTsuchiyaScore(h, race, patches, masterData)));
  }
  const probs = top3Probabilities(race);
  if (probs.size === 0) return [];
  const values = winValues(race);
  return sortPredictions(race.horses.map(h => {
    let rule: Prediction | undefined;
    try {
      rule = calculateTsuchiyaScore(h, race, patches, masterData);
    } catch (e) {
      // ルールは参考なので、失敗しても予想は止めない
      console.error("Rule score error:", h.name, e);
    }
    const prob = probs.get(h.number);
    const potential = Math.round((prob ?? 0) * 1000) / 10;
    return {
      horseId: h.id, horseName: h.name, horseNumber: h.number,
      potential, evIndex: potential, prob,
      winEv: values.get(h.number)?.ev, winBuy: values.get(h.number)?.buy,
      ruleScore: rule?.potential, darkness: rule?.darkness ?? 0,
      tags: rule?.tags ?? [], aptitudeTags: rule?.aptitudeTags ?? [], targetTag: rule?.targetTag,
    };
  }));
}
