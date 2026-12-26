"""
predict_race.py

=============================================================================
Tsuchiya Protocol-Omega - テキストベース予想実行スクリプト
=============================================================================
JRAの「出馬表テキスト（.txt）」を読み取り、全場まとめ + 前走成績モデル
(ml/jra_pooled.py) で各馬の3着以内確率と予想印（◎ ◯ ▲ △）を出力します。

使用方法:
  py predict_race.py --file 予想したい出馬表.txt --venue 東京
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ml'))
from jra_pooled import VENUE_CODES, load_model, predict_card
from text_parser import parse_text

MARKS = ['◎', '◯', '▲', '△', '△', '△']


def predict(path: str, venue: str) -> bool:
    if venue not in VENUE_CODES:
        print(f"❌ エラー: {venue} は未対応です（このスクリプトはJRA10場のみ対応）。")
        return False

    with open(path, encoding='utf-8', errors='replace') as f:
        parsed = parse_text(f.read())
    if parsed.get('format') != 'jra' or not parsed['horses']:
        print("❌ JRAの出馬表として読み取れませんでした。")
        return False
    found = parsed['race_info'].get('venue')
    if found != venue:
        print(f"❌ エラー: 出馬表の競馬場は「{found or '不明'}」です（指定: {venue}）。")
        return False

    df, dropped, unknown = predict_card(parsed)
    if df.empty:
        print("❌ エラー: 単勝オッズが1頭も読み取れませんでした。")
        print("   このモデルはオッズを土台にしているため、オッズなしでは予想できません。")
        return False
    if dropped:
        print(f"⚠️  オッズがない馬を除いて予想します（取消・除外など）: {dropped}")
    if unknown:
        print(f"⚠️  成績データにない騎手（平均値で補完）: {unknown}")
    if VENUE_CODES[venue] not in load_model()[1]['venues']:
        print(f"⚠️  {venue}の成績データがないため、他場のデータだけで予想しています。{venue}での精度は未確認です。")

    print(f"\n===========================================================")
    print(f"🚀 {venue}競馬 予測結果（{len(df)}頭立て）")
    print(f"===========================================================\n")
    print(f"{'印':<2} {'馬番':<3} {'馬名':<15} {'スコア':<8} {'騎手':<10} {'種牡馬'}")
    print("-" * 60)
    for i, r in df.iterrows():
        mark = MARKS[i] if i < len(MARKS) else "  "
        print(f"{mark:<2} {int(r['number']):<4} {r['name']:<15} {r['score']:.4f}   {r['jockey_name']:<10} {r['sire']}")
    print("\n※スコアは3着以内に入る確率の推定値です。")
    return True


def main():
    parser = argparse.ArgumentParser(description='出馬表テキストから予測を実行する')
    parser.add_argument('--file', '-f', required=True, help='出馬表のテキストファイル')
    parser.add_argument('--venue', '-v', required=True, help='対象の競馬場（例: 東京）')
    args = parser.parse_args()

    if not os.path.exists(args.file):
        print(f"❌ エラー: ファイルが見つかりません ({args.file})")
        sys.exit(1)

    print(f"⏳ テキストを解析しています: {args.file}")
    if not predict(args.file, args.venue):
        sys.exit(1)


if __name__ == "__main__":
    main()
