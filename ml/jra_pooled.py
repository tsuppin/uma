# =============================================================================
# ml/jra_pooled.py
# JRA全場まとめ + 前走成績モデル（学習・検証・推論で同じ特徴量を使う）
#
#   学習:  python ml/jra_pooled.py
#   検証:  python ml/jra_pooled.py --eval      （最新年を除いて学習し、最新年で評価）
#   年を追加したとき: python ml/jra_pooled.py --rebuild-calendar
#   画面アプリ用に書き出すだけ: python ml/jra_pooled.py --export-app （学習時は自動で書き出す）
#
# 画面アプリは app/lib/raceModel.ts で同じ計算をしている。特徴量を変えるときは両方を直すこと。
#
# 予測 = オッズから求めた確率（ロジスティック回帰）を土台に、LightGBM で補正する。
#
# 成績CSVには日付がない。前走を特定するため、開催の順番を
# 「今走の馬体重 - 増減 = 前走の馬体重」が最も多く成り立つ並びとして推定し、
# ml/jra_calendar.json に保存している。馬体重で前走と確認できない行は前走なしとして扱う。
# =============================================================================

import argparse
import functools
import glob
import json
import os
import re
import unicodedata
from datetime import date

import lightgbm as lgb
import numpy as np
import pandas as pd

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, 'keiba_data')
CALENDAR_PATH = os.path.join(BASE_DIR, 'ml', 'jra_calendar.json')
MODEL_PATH = os.path.join(DATA_DIR, 'jra_pooled_model.txt')
META_PATH = os.path.join(DATA_DIR, 'jra_pooled_meta.json')
WIN_MODEL_PATH = os.path.join(DATA_DIR, 'jra_win_model.txt')   # 1着の確率（単勝の期待値用）
WIN_META_PATH = os.path.join(DATA_DIR, 'jra_win_meta.json')
APP_MODEL_PATH = os.path.join(BASE_DIR, 'app', 'lib', 'jraModel.json')

VENUE_CODES = {'札幌': '01', '函館': '02', '福島': '03', '新潟': '04', '東京': '05',
               '中山': '06', '中京': '07', '京都': '08', '阪神': '09', '小倉': '10'}
ROMAN_VENUES = {'sapporo': '札幌', 'hakodate': '函館', 'fukushima': '福島', 'niigata': '新潟', 'tokyo': '東京',
                'nakayama': '中山', 'chukyo': '中京', 'kyoto': '京都', 'hanshin': '阪神', 'kokura': '小倉'}
MARKS = ['◎', '◯', '▲', '△', '△', '△']

FEATURES = [
    'frame', 'number', 'kinryo', 'odds', 'pop', 'age', 'sex', 'jockey_te', 'imp', 'heads',
    'p_res', 'p_pop', 'p_td', 'p_heads', 'p_rel', 'p_gap', 'p_weeks', 'p_weight',
    'p_jockey_changed', 'p_venue_changed', 'p_kinryo_diff',
    'p2_res', 'p2_td', 'p2_pop', 'p3_res', 'p3_td', 'm_td', 'm_rel', 'b_td', 'has_prev',
]
PREV_FEATURES = [f for f in FEATURES if re.match(r'^(p\d?|m|b)_', f)]

PARAMS = dict(objective='binary', learning_rate=0.03, num_leaves=15, min_child_samples=200,
              feature_fraction=0.8, bagging_fraction=0.8, bagging_freq=5, lambda_l2=5,
              verbose=-1, seed=1)
ROUNDS = 100

# 単勝の「買い候補」: 期待値（1着の確率×単勝オッズ）がこの値以上で、オッズが上限未満の馬。
# 2023〜25年の検証で回収率は約86%（毎レース◎を買うと約80%）。100%を超える基準ではない。
# app/lib/raceModel.ts にも同じ値がある
BUY_MIN_EV, BUY_MAX_ODDS = 0.85, 20


def normalize_jockey(name) -> str:
    """騎手名の表記ゆれ（全角半角・空白・減量記号）を揃える"""
    return re.sub(r'[\s▲△☆◇★]', '', unicodedata.normalize('NFKC', str(name or '')))


def match_jockey(name, known) -> str:
    """
    出馬表の騎手名を成績CSVの表記に合わせる。
    CSVは4文字までで、外国人騎手は頭文字が省かれることがある（C.ルメール→ルメール、M.デムーロ→M.デム）。
    """
    full = normalize_jockey(name)
    short = re.sub(r'^[A-Z]\.', '', full)
    return next((c for c in (full, full[:4], short, short[:4]) if c in known), full)


# =============================================================================
# 特徴量（学習・推論で共通）
#   必要な列: race_id frame number kinryo odds pop age sex jockey venue week has_prev
#             と、k走前 (k=1,2,3) の res_k pop_k td_k heads_k weight_k jockey_k venue_k week_k kinryo_k
# =============================================================================

def make_features(d: pd.DataFrame) -> pd.DataFrame:
    d = d.copy()
    inv = 1 / d['odds']
    by_race = inv.groupby(d['race_id'])
    d['imp'] = inv / by_race.transform('sum')
    d['heads'] = by_race.transform('count')

    rel = [d[f'res_{k}'] / d[f'heads_{k}'] for k in (1, 2, 3)]
    tds = d[['td_1', 'td_2', 'td_3']]
    d['p_res'], d['p_pop'], d['p_td'], d['p_heads'] = d['res_1'], d['pop_1'], d['td_1'], d['heads_1']
    d['p_rel'], d['p_gap'] = rel[0], d['res_1'] - d['pop_1']
    d['p_weeks'], d['p_weight'] = d['week'] - d['week_1'], d['weight_1']
    d['p_jockey_changed'] = (d['jockey'] != d['jockey_1']).astype(float)
    d['p_venue_changed'] = (d['venue'] != d['venue_1']).astype(float)
    d['p_kinryo_diff'] = d['kinryo'] - d['kinryo_1']
    d['p2_res'], d['p2_td'], d['p2_pop'] = d['res_2'], d['td_2'], d['pop_2']
    d['p3_res'], d['p3_td'] = d['res_3'], d['td_3']
    d['m_td'], d['b_td'] = tds.mean(axis=1), tds.min(axis=1)
    d['m_rel'] = pd.concat(rel, axis=1).mean(axis=1)
    d.loc[d['has_prev'] != 1, PREV_FEATURES] = np.nan
    return d


def _odds_matrix(d: pd.DataFrame) -> np.ndarray:
    return np.c_[np.log(d['odds']), np.log(d['imp']), d['heads']].astype(float)


# =============================================================================
# 学習
# =============================================================================

def load_results() -> pd.DataFrame:
    """成績CSVを読む。ファイル名ではなく race_id の競馬場コードを正とする"""
    frames = [pd.read_csv(f, low_memory=False, dtype={'race_id': str})
              for f in sorted(glob.glob(os.path.join(DATA_DIR, '*_20*_full.csv')))]
    r = pd.concat(frames, ignore_index=True)
    before = len(r)
    r = r.drop_duplicates(['race_id', '馬番']).reset_index(drop=True)
    if before != len(r):
        print(f"[WARN] 別ファイルと重複するレースの {before - len(r)} 行を除きました")
    weight = r['馬体重'].astype(str).str.extract(r'^(\d+)\(([+-]?\d+)\)').astype(float)
    t = r['タイム'].astype(str).str.extract(r'^(?:(\d+):)?(\d+\.\d)$').astype(float)
    d = pd.DataFrame({
        'race_id': r['race_id'], 'horse': r['馬名'],
        'year': r['race_id'].str[:4].astype(int), 'venue': r['race_id'].str[4:6],
        'kai': r['race_id'].str[6:8].astype(int), 'day': r['race_id'].str[8:10].astype(int),
        'frame': r['枠番'], 'number': r['馬番'], 'kinryo': pd.to_numeric(r['斤量'], errors='coerce'),
        'odds': pd.to_numeric(r['単勝'], errors='coerce'), 'pop': pd.to_numeric(r['人気'], errors='coerce'),
        'res': pd.to_numeric(r['着順'], errors='coerce'),
        'sex': r['性齢'].str[0].map({'牡': 0, '牝': 1, 'セ': 2}),
        'age': pd.to_numeric(r['性齢'].str[1:], errors='coerce'),
        'jockey': r['騎手'].map(normalize_jockey),
        'weight': weight[0], 'weight_chg': weight[1], 'time': t[0].fillna(0) * 60 + t[1],
    })
    d['td'] = (d['time'] - d.groupby('race_id')['time'].transform('min')).clip(0, 10)
    return d


# 開催開始週の初期値（1年の第何週か）。ここから馬体重の整合で補正する
_WEEK_GUESS = {
    '06': [0, 8, 12, 35, 48], '05': [4, 16, 22, 40, 44], '07': [0, 10, 22, 35, 48, 48],
    '08': [0, 4, 15, 21, 40, 44], '09': [7, 12, 22, 35, 40, 48], '10': [2, 6, 26, 32],
    '04': [16, 29, 32, 41], '01': [28, 32], '02': [22, 26], '03': [14, 26, 44],
}


def rebuild_calendar(d: pd.DataFrame) -> dict:
    calendar = {}
    for year, g in d.groupby('year'):
        horse = g['horse'].astype('category').cat.codes.values
        keys = sorted(set(zip(g['venue'], g['kai'])))
        index = {k: i for i, k in enumerate(keys)}
        meet = np.array([index[k] for k in zip(g['venue'], g['kai'])])
        offset, day = (g['day'].values - 1) // 2, g['day'].values
        w, prev_w = g['weight'].values, (g['weight'] - g['weight_chg']).values
        guess = np.array([(_WEEK_GUESS[v] + [48] * 9)[k - 1] for v, k in keys])

        def score(start, rate=False):
            week = start[meet] + offset
            o = np.lexsort((week * 100 + day, horse))
            ok = (horse[o][1:] == horse[o][:-1]) & np.isfinite(prev_w[o][1:]) & np.isfinite(w[o][:-1])
            hit = ok & (prev_w[o][1:] == w[o][:-1])
            if rate:
                return hit.sum() / ok.sum()
            clash = ok & (week[o][1:] == week[o][:-1])
            return hit.sum() - clash.sum() - 1e-3 * np.abs(start - guess).sum()

        start = guess.copy()
        best = score(start)
        changed = True
        while changed:
            changed = False
            for i, (v, _) in enumerate(keys):
                same = [j for j, k in enumerate(keys) if k[0] == v]
                for x in range(52):
                    cand = start.copy()
                    cand[i] = x
                    if any(cand[a] >= cand[b] for a, b in zip(same, same[1:])):
                        continue
                    s = score(cand)
                    if s > best:
                        best, start, changed = s, cand, True
        print(f"[CAL] {year}: 馬体重で前走と一致 {score(start, True):.1%}")
        calendar[str(year)] = {f"{v}-{k}": int(x) for (v, k), x in zip(keys, start)}
    return calendar


def build_training_frame(d: pd.DataFrame, calendar: dict) -> pd.DataFrame:
    missing = sorted({str(y) for y in d['year']} - set(calendar))
    if missing:
        raise SystemExit(f"開催順のない年があります: {missing}  → --rebuild-calendar を付けて実行してください")
    start = [calendar[str(y)][f"{v}-{k}"] for y, v, k in zip(d['year'], d['venue'], d['kai'])]
    d = d.assign(week=(d['year'] - d['year'].min()) * 52 + np.array(start) + (d['day'] - 1) // 2)
    d['heads'] = d.groupby('race_id')['odds'].transform('count')
    # 出馬表の過去走と同じく、完走したレースだけを過去走として数える
    d = d[d['res'].notna()].sort_values(['horse', 'week', 'day']).reset_index(drop=True)
    g = d.groupby('horse')
    for k in (1, 2, 3):
        for c in ('res', 'pop', 'td', 'heads', 'weight', 'jockey', 'venue', 'week', 'kinryo'):
            d[f'{c}_{k}'] = g[c].shift(k)
    d['has_prev'] = (d['weight_1'] == d['weight'] - d['weight_chg']).astype(float)
    d['y'] = (d['res'] <= 3).astype(int)
    return make_features(d.dropna(subset=['odds', 'pop']))


def fit(train: pd.DataFrame, features=None):
    from sklearn.linear_model import LogisticRegression
    features = features or FEATURES
    mean = float(train['y'].mean())
    s = train.groupby('jockey')['y'].agg(['count', 'sum'])
    te = ((s['sum'] + 10 * mean) / (s['count'] + 10)).to_dict()
    train = train.assign(jockey_te=train['jockey'].map(te))
    lr = LogisticRegression(max_iter=2000).fit(_odds_matrix(train), train['y'])
    meta = {'features': features, 'coef': lr.coef_[0].tolist(), 'intercept': float(lr.intercept_[0]),
            'jockey_te': te, 'jockey_mean': mean,
            'venues': sorted(train['venue'].unique()), 'years': sorted(int(y) for y in train['year'].unique())}
    booster = lgb.train(PARAMS, lgb.Dataset(train[features].astype(float), train['y'],
                                            init_score=lr.decision_function(_odds_matrix(train))), ROUNDS)
    return booster, meta


def win_target(d: pd.DataFrame) -> pd.DataFrame:
    return d.assign(y=(d['res'] == 1).astype(int))


def win_prob(d: pd.DataFrame, booster, meta: dict) -> pd.Series:
    """1着の確率。同じレースの合計が1になるように揃える"""
    p = pd.Series(predict_frame(d, booster, meta), index=d.index)
    return p / p.groupby(d['race_id']).transform('sum')


def odds_score(d: pd.DataFrame, meta: dict) -> np.ndarray:
    return _odds_matrix(d) @ np.array(meta['coef']) + meta['intercept']


def predict_frame(d: pd.DataFrame, booster, meta: dict) -> np.ndarray:
    """make_features 済みの表から3着以内確率を返す"""
    d = d.assign(jockey_te=d['jockey'].map(meta['jockey_te']).astype(float).fillna(meta['jockey_mean']))
    raw = booster.predict(d[meta['features']].astype(float), raw_score=True) + odds_score(d, meta)
    return 1 / (1 + np.exp(-raw))


# =============================================================================
# 推論（出馬表 → 予想）
# =============================================================================

@functools.lru_cache(maxsize=1)
def load_model():
    with open(META_PATH, encoding='utf-8') as f:
        return lgb.Booster(model_file=MODEL_PATH), json.load(f)


def _app_model(model_path: str, meta_path: str) -> dict:
    with open(meta_path, encoding='utf-8') as f:
        meta = json.load(f)
    with open(model_path, encoding='utf-8') as f:
        blocks = f.read().split('end of trees')[0].split('\nTree=')[1:]
    trees = []
    for block in blocks:
        kv = dict(line.split('=', 1) for line in block.splitlines()[1:] if '=' in line)
        ints = {k: [int(x) for x in kv[k].split()] for k in ('split_feature', 'decision_type', 'left_child', 'right_child')}
        missing = {2: 0, 0: 0, 10: 1, 8: 2}  # LightGBM の decision_type（数値の分岐のみ）
        trees.append({'f': ints['split_feature'], 't': [float(x) for x in kv['threshold'].split()],
                      'd': [missing[x] for x in ints['decision_type']],
                      'l': ints['left_child'], 'r': ints['right_child'],
                      'v': [float(x) for x in kv['leaf_value'].split()]})
    return {**{k: meta[k] for k in ('features', 'coef', 'intercept', 'jockey_te', 'jockey_mean', 'years')}, 'trees': trees}


def export_app_model():
    """
    保存済みのモデル（3着以内と1着）を、画面アプリが読むJSONに書き出す。
    木: f=特徴量番号 t=しきい値 d=欠損の扱い（0:0とみなす 1:左へ 2:右へ） l,r=子（負なら葉 ~i） v=葉の値
    """
    out = {'top3': _app_model(MODEL_PATH, META_PATH), 'win': _app_model(WIN_MODEL_PATH, WIN_META_PATH)}
    with open(APP_MODEL_PATH, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f"[SAVE] {APP_MODEL_PATH}")


def _day_number(s) -> float:
    try:
        return date.fromisoformat(s).toordinal()
    except (TypeError, ValueError):
        return np.nan


def frame_from_card(parsed: dict, known_jockeys) -> pd.DataFrame:
    """text_parser.parse_text() の結果を、特徴量計算に必要な列へ変換する"""
    info = parsed['race_info']
    today = _day_number(info.get('date'))
    rows = []
    for h in parsed['horses']:
        past = h.get('past_races', [])[:3]
        row = {
            'race_id': 'card', 'name': h['name'], 'jockey_name': h['jockey'], 'sire': h.get('sire', ''),
            'frame': h['frame'], 'number': h['number'], 'kinryo': h['kinryo'],
            'odds': h['odds'] or np.nan, 'pop': h['popularity'] or np.nan, 'age': h['age'],
            'sex': {'牡': 0, '牝': 1}.get(h['gender'], 2),
            'jockey': match_jockey(h['jockey'], known_jockeys), 'venue': VENUE_CODES.get(info.get('venue')),
            'week': 0.0, 'has_prev': 1.0 if past else 0.0,
        }
        for k in (1, 2, 3):
            p = past[k - 1] if len(past) >= k else {}
            row.update({
                f'res_{k}': p.get('result') or np.nan, f'pop_{k}': p.get('popularity') or np.nan,
                # time_diff は1着馬との差。1着のときは2着との差なので 0 にする
                f'td_{k}': (0.0 if p['result'] == 1 else min(abs(p['time_diff']), 10)) if p else np.nan,
                f'heads_{k}': p.get('head_count') or np.nan, f'weight_{k}': p.get('weight') or np.nan,
                f'jockey_{k}': match_jockey(p.get('jockey'), known_jockeys), f'venue_{k}': VENUE_CODES.get(p.get('venue')),
                f'week_{k}': np.round((_day_number(p.get('date')) - today) / 7), f'kinryo_{k}': p.get('kinryo') or np.nan,
            })
        rows.append(row)
    return pd.DataFrame(rows)


def predict_card(parsed: dict):
    """
    戻り値: (予想の表, オッズがなく除いた馬名, 成績のない騎手名)
    """
    booster, meta = load_model()
    d = frame_from_card(parsed, meta['jockey_te'])
    dropped = d.loc[d['odds'].isna(), 'name'].tolist()
    d = d[d['odds'].notna()].reset_index(drop=True)
    if d.empty:
        return d, dropped, []
    d['pop'] = d['pop'].fillna(d['odds'].rank(method='min'))
    d = make_features(d)
    d['score'] = predict_frame(d, booster, meta)
    unknown = d.loc[~d['jockey'].isin(list(meta['jockey_te'])), 'jockey_name'].tolist()
    return d.sort_values('score', ascending=False).reset_index(drop=True), dropped, unknown


def predict_text(text: str, venue: str = None):
    """
    JRA出馬表テキストを予想する。predict_race.py と api/main.py の共通入口。

    venue は「東京」か 'tokyo'。省略すると出馬表の競馬場を使う。
    戻り値: (race_info, 予想の表, 注意書きのリスト)。予想できない入力は ValueError。
    """
    from text_parser import parse_text

    if venue:
        venue = ROMAN_VENUES.get(venue.strip().lower(), venue.strip())
        if venue not in VENUE_CODES:
            raise ValueError(f"{venue} は未対応です（JRA10場のみ対応）。")
    parsed = parse_text(text)
    if parsed.get('format') != 'jra' or not parsed['horses']:
        raise ValueError("JRAの出馬表として読み取れませんでした。")
    info = parsed['race_info']
    found = info.get('venue')
    if found not in VENUE_CODES or (venue and found != venue):
        raise ValueError(f"出馬表の競馬場は「{found or '不明'}」です（指定: {venue or 'なし'}）。")

    df, dropped, unknown = predict_card(parsed)
    if df.empty:
        raise ValueError("単勝オッズが1頭も読み取れませんでした。"
                         "このモデルはオッズを土台にしているため、オッズなしでは予想できません。")
    notes = []
    if dropped:
        notes.append(f"オッズがない馬を除いて予想します（取消・除外など）: {'、'.join(dropped)}")
    if unknown:
        notes.append(f"成績データにない騎手（平均値で補完）: {'、'.join(unknown)}")
    if VENUE_CODES[found] not in load_model()[1]['venues']:
        notes.append(f"{found}の成績データがないため、他場のデータだけで予想しています。{found}での精度は未確認です。")
    df['mark'] = (MARKS + [''] * len(df))[:len(df)]
    return info, df, notes


# =============================================================================

def evaluate(data: pd.DataFrame, features=None):
    from sklearn.metrics import log_loss, roc_auc_score
    last = data['year'].max()
    train, test = data[data['year'] < last], data[data['year'] == last]
    booster, meta = fit(train, features)
    for name, p in (('オッズのみ', 1 / (1 + np.exp(-odds_score(test, meta)))),
                    ('このモデル', predict_frame(test, booster, meta))):
        top = test.loc[pd.Series(p, index=test.index).groupby(test['race_id']).idxmax()]
        print(f"[EVAL {last}] {name}: AUC {roc_auc_score(test['y'], p):.4f} / logloss {log_loss(test['y'], p):.5f}"
              f" / ◎3着内 {top['y'].mean():.1%} / ◎単勝回収率 {(top['odds'] * (top['res'] == 1)).mean():.1%}")


def evaluate_win(data: pd.DataFrame):
    last = data['year'].max()
    train, test = data[data['year'] < last], data[data['year'] == last]
    booster, meta = fit(win_target(train))
    ev = win_prob(test, booster, meta) * test['odds']
    ret = test['odds'] * (test['res'] == 1)
    buy = (ev >= BUY_MIN_EV) & (test['odds'] < BUY_MAX_ODDS)
    print(f"[EVAL {last}] 単勝の回収率: 買い候補 {ret[buy].mean():.1%}（{buy.sum()}点） / 見送り {ret[~buy].mean():.1%}（{(~buy).sum()}点）")


def save_model(data: pd.DataFrame, model_path: str, meta_path: str):
    booster, meta = fit(data)
    booster.save_model(model_path)
    with open(meta_path, 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print(f"[SAVE] {model_path}")


def main():
    ap = argparse.ArgumentParser(description='JRA全場まとめ + 前走成績モデルの学習')
    ap.add_argument('--eval', action='store_true', help='最新年で検証だけ行う（モデルは保存しない）')
    ap.add_argument('--rebuild-calendar', action='store_true', help='開催順を推定し直す')
    ap.add_argument('--export-app', action='store_true', help='学習せず、保存済みモデルを画面アプリ用に書き出す')
    args = ap.parse_args()

    if args.export_app:
        export_app_model()
        return
    results = load_results()
    if args.rebuild_calendar:
        with open(CALENDAR_PATH, 'w', encoding='utf-8') as f:
            json.dump(rebuild_calendar(results), f, indent=1)
    with open(CALENDAR_PATH, encoding='utf-8') as f:
        data = build_training_frame(results, json.load(f))
    print(f"[INFO] {len(data)} 行 / {data['race_id'].nunique()} レース / 前走を確認できた割合 {data['has_prev'].mean():.1%}")

    if args.eval:
        evaluate(data)
        evaluate_win(data)
        return
    save_model(data, MODEL_PATH, META_PATH)
    save_model(win_target(data), WIN_MODEL_PATH, WIN_META_PATH)
    export_app_model()


if __name__ == '__main__':
    main()
