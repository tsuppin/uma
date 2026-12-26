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
from jra_pooled import predict_text


def predict(path: str, venue: str) -> bool:
    with open(path, encoding='utf-8', errors='replace') as f:
        text = f.read()
    try:
        info, df, notes = predict_text(text, venue)
    except ValueError as e:
        print(f"❌ エラー: {e}")
        return False
    for note in notes:
        print(f"⚠️  {note}")

    print(f"\n===========================================================")
    print(f"🚀 {info['venue']}競馬 予測結果（{len(df)}頭立て）")
    print(f"===========================================================\n")
    print(f"{'印':<2} {'馬番':<3} {'馬名':<15} {'スコア':<8} {'騎手':<10} {'種牡馬'}")
    print("-" * 60)
    for _, r in df.iterrows():
        print(f"{r['mark']:<2} {int(r['number']):<4} {r['name']:<15} {r['score']:.4f}   {r['jockey_name']:<10} {r['sire']}")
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
