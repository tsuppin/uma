// WIN5の買い目。5レースの1着をすべて当てる確率が高い順に、決まった点数だけ選ぶ
import { Race } from "../types";
import { jraWinProbabilities } from "./jraModel";

export const WIN5_POINTS = 3;

export interface Win5Ticket { numbers: number[]; prob: number } // numbers は races と同じ並びの馬番

/** オッズが未発表のレースが1つでもあれば空 */
export function win5Tickets(races: Race[], points = WIN5_POINTS): Win5Ticket[] {
  let tickets: Win5Ticket[] = [{ numbers: [], prob: 1 }];
  for (const race of races) {
    // 上位N通りに入る馬は、必ず各レースの上位N頭の中にいる（途中の組み合わせも同じ）
    const horses = [...jraWinProbabilities(race)].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, points);
    tickets = tickets
      .flatMap(t => horses.map(([number, p]) => ({ numbers: [...t.numbers, number], prob: t.prob * p })))
      .sort((a, b) => b.prob - a.prob)
      .slice(0, points);
  }
  return tickets;
}
