"""
地方競馬の予想モデルの学習と検証（GitHub Actions で ml/nar_collect.ts のあとに動かす）

  python ml/train_nar.py 作業フォルダ
  python ml/train_nar.py --export-app   保存済みのモデルを画面アプリ用（app/lib/narModel.json）に書き出す

JRA（jra_pooled.py）と同じ特徴量・同じ学習方法。検証は最後の3か月を使い、それより前だけで学習する。
書き出すのはモデルと検証結果だけで、元データは残さない。
"""
import json
import os
import sys

import numpy as np
import pandas as pd

from jra_pooled import (BASE_DIR, BUY_MAX_ODDS, BUY_MIN_EV, DATA_DIR, _app_model, fit, make_features, normalize_jockey,
                        predict_frame, save_model, win_prob, win_target)

TEST_MONTHS = 3
BETS = [('win', '単勝'), ('exacta', '馬単'), ('quinella', '馬連'), ('wide', 'ワイド'), ('trifecta', '3連単'), ('trio', '3連複')]


def load(path):
    rows, refunds = [], {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            race = json.loads(line)
            refunds[race['id']] = race['refunds']
            day = pd.Timestamp(race['date'])
            for h in race['horses']:
                if not h['odds']:
                    continue
                past = h['past']
                row = dict(race_id=race['id'], date=race['date'], venue=race['venue'], number=h['number'], frame=h['frame'],
                           age=h['age'] or np.nan, sex={'牡': 0, '牝': 1}.get(h['sex'], 2), jockey=normalize_jockey(h['jockey']),
                           kinryo=h['kinryo'] or np.nan, odds=h['odds'], pop=h['pop'] or np.nan, res=h['res'] or np.nan,
                           rule=h['rule'], dark=h['dark'], week=0.0, has_prev=1.0 if past else 0.0)
                for k in (1, 2, 3):
                    p = past[k - 1] if len(past) >= k else {}
                    td = p.get('td')
                    row.update({
                        f'res_{k}': p.get('res') or np.nan, f'pop_{k}': p.get('pop') or np.nan,
                        f'td_{k}': np.nan if not p else 0.0 if p['res'] == 1 else np.nan if td is None else min(abs(td), 10),
                        f'heads_{k}': p.get('heads') or np.nan, f'weight_{k}': p.get('weight') or np.nan,
                        f'jockey_{k}': normalize_jockey(p.get('jockey')), f'venue_{k}': p.get('venue'),
                        f'week_{k}': np.round((pd.Timestamp(p['date']) - day).days / 7) if p else np.nan,
                        f'kinryo_{k}': p.get('kinryo') or np.nan,
                    })
                rows.append(row)
    d = pd.DataFrame(rows)
    d['year'] = d['date'].str[:4].astype(int)
    d['pop'] = d['pop'].fillna(d.groupby('race_id')['odds'].rank(method='min'))
    d = make_features(d)
    d['y'] = (d['res'] <= 3).astype(int)
    return d, refunds


def tickets(o):
    a, b, c = o[:3]
    s = lambda *x: '-'.join(map(str, sorted(x)))
    r = lambda *x: '→'.join(map(str, x))
    return {'win': [str(a)], 'exacta': [r(a, b), r(b, a)], 'quinella': [s(a, b)], 'wide': [s(a, b)],
            'trifecta': [r(a, b, c), r(a, c, b)], 'trio': [s(a, b, c)]}


def paid(refunds, bet):
    out = {}
    for x in refunds.get(bet) or []:
        combo = x.get('horse') or x.get('combination')
        if '→' not in combo:
            combo = '-'.join(map(str, sorted(int(n) for n in combo.split('-'))))
        out[combo] = x['payout']
    return out


def evaluate(test, refunds, orders):
    """予想方法ごとの◎の成績と、アプリの買い目（1レース8点）の回収率"""
    res = {k: {} for k in orders}
    groups = {r: g for r, g in test.groupby('race_id') if len(g) >= 4}
    for name, cols in orders.items():
        top, spent, back, hit = [], {b: 0 for b, _ in BETS}, {b: 0 for b, _ in BETS}, {b: 0 for b, _ in BETS}
        for r, g in groups.items():
            o = g.sort_values(list(cols) + ['number'], ascending=[False] * len(cols) + [True])
            top.append((o['res'].iloc[0] <= 3, o['res'].iloc[0] == 1))
            t = tickets(o['number'].tolist())
            for b, _ in BETS:
                p = paid(refunds[r], b)
                got = sum(p.get(x, 0) for x in t[b])
                spent[b] += 100 * len(t[b]); back[b] += got; hit[b] += got > 0
        n = len(groups)
        res[name] = dict(races=n, top3=float(np.mean([x[0] for x in top])), win=float(np.mean([x[1] for x in top])),
                         roi={b: back[b] / spent[b] for b, _ in BETS}, hit={b: hit[b] / n for b, _ in BETS},
                         total=sum(back.values()) / sum(spent.values()))
    return res


def buy_line(test, refunds, ev, low, high, max_odds):
    q = test[(ev >= low) & (ev < high) & (test['odds'] < max_odds)]
    back = np.array([paid(refunds[r], 'win').get(str(n), 0) / 100 for r, n in zip(q['race_id'], q['number'])])
    if len(back) == 0:
        return None
    return dict(points=len(back), hit=float((back > 0).mean()), roi=float(back.mean()), error=float(1.96 * back.std() / len(back) ** .5))


def main(work):
    d, refunds = load(os.path.join(work, 'races.jsonl'))
    with open(os.path.join(work, 'collect.json'), encoding='utf-8') as f:
        collected = json.load(f)
    months = d['date'].str[:7]
    cut = sorted(months.unique())[-TEST_MONTHS]
    train, test = d[months < cut].copy(), d[months >= cut].copy()

    top3, meta3 = fit(train)
    win, meta1 = fit(win_target(train))
    test['model'] = predict_frame(test, top3, meta3)
    test['fav'] = -test['odds']
    test['rule'] = test['rule'].astype(float).fillna(-1e9)
    test['dark'] = test['dark'].astype(float).fillna(0)
    ev = win_prob(test, win, meta1) * test['odds']

    result = evaluate(test, refunds, {'今のルール': ('rule', 'dark'), '1番人気順': ('fav',), 'モデル': ('model',)})
    base = result['モデル']['races']
    chance = float((test['y'].groupby(test['race_id']).mean()).mean())
    buys = {f'{BUY_MIN_EV}以上・{BUY_MAX_ODDS}倍未満（JRAと同じ基準）': buy_line(test, refunds, ev, BUY_MIN_EV, 1e9, BUY_MAX_ODDS),
            **{f'{t}以上・{BUY_MAX_ODDS}倍未満': buy_line(test, refunds, ev, t, 1e9, BUY_MAX_ODDS) for t in (0.75, 0.8, 0.9, 0.95, 1.0)},
            f'{BUY_MIN_EV}未満': buy_line(test, refunds, ev, 0, BUY_MIN_EV, 1e9), '50倍以上': buy_line(test[test['odds'] >= 50], refunds, ev[test['odds'] >= 50], 0, 1e9, 1e9),
            '全部の馬': buy_line(test, refunds, ev, 0, 1e9, 1e9)}
    venues = {}
    for v, g in test.groupby('venue'):
        e = evaluate(g, refunds, {'今のルール': ('rule', 'dark'), 'モデル': ('model',)})
        venues[v] = {k: dict(races=x['races'], top3=x['top3']) for k, x in e.items()}

    pct = lambda x: f'{x:.1%}'
    lines = ['# 地方競馬モデルの検証結果', '',
             f'- 学習: {train["date"].min()}〜{train["date"].max()}（{train["race_id"].nunique()}レース、{len(train)}頭）',
             f'- 検証: {test["date"].min()}〜{test["date"].max()}（4頭以上の{base}レース）',
             f'- 適当に1頭選んだときの3着内: {pct(chance)}', f'- 取り込みの内訳: {json.dumps(collected, ensure_ascii=False)}', '',
             '| 予想方法 | ◎3着内 | ◎勝率 | ' + ' | '.join(f'{n}' for _, n in BETS) + ' | 8点合計 |', '|---' * (len(BETS) + 4) + '|']
    for k, x in result.items():
        lines.append(f'| {k} | {pct(x["top3"])} | {pct(x["win"])} | ' + ' | '.join(f'{pct(x["roi"][b])}（的中{pct(x["hit"][b])}）' for b, _ in BETS) + f' | {pct(x["total"])} |')
    lines += ['', '券種の列は回収率。', '', '| 単勝の期待値 | 点数 | 的中 | 回収率 | 誤差 |', '|---|---|---|---|---|']
    lines += [f'| {k} | {x["points"]} | {pct(x["hit"])} | {pct(x["roi"])} | ±{pct(x["error"])} |' for k, x in buys.items() if x]
    lines += ['', '| 競馬場 | レース | 今のルール ◎3着内 | モデル ◎3着内 |', '|---|---|---|---|']
    lines += [f'| {v} | {x["モデル"]["races"]} | {pct(x["今のルール"]["top3"])} | {pct(x["モデル"]["top3"])} |' for v, x in venues.items()]
    text = '\n'.join(lines) + '\n'
    print(text)
    with open(os.path.join(DATA_DIR, 'nar_report.md'), 'w', encoding='utf-8') as f:
        f.write(text)

    # アプリで使う候補は、全期間で学習し直したもの
    for name, frame in (('top3', d), ('win', win_target(d))):
        save_model(frame, os.path.join(DATA_DIR, f'nar_{name}_model.txt'), os.path.join(DATA_DIR, f'nar_{name}_meta.json'))


def export_app():
    out = {n: _app_model(*(os.path.join(DATA_DIR, f'nar_{n}_{f}') for f in ('model.txt', 'meta.json'))) for n in ('top3', 'win')}
    with open(os.path.join(BASE_DIR, 'app', 'lib', 'narModel.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))


if __name__ == '__main__':
    export_app() if sys.argv[1] == '--export-app' else main(sys.argv[1])
