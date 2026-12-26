"""
api/main.py
=============================================================================
Tsuchiya Protocol-Omega API

POST /api/predict     JRA出馬表テキストから予想（全場まとめ + 前走成績モデル: ml/jra_pooled.py）
GET  /api/venues      対応競馬場
GET  /health          稼働確認
POST /api/predict/v5  旧v5モデル（Keiba_AI_Models）
POST /api/learn/v5    旧v5モデルの追加学習

起動: python api/main.py   （必要: fastapi uvicorn lightgbm pandas numpy）
=============================================================================
"""

import os
import sys
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# =============================================================================
# API メタデータ定義
# =============================================================================
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BASE_DIR, 'ml'))
from jra_pooled import ROMAN_VENUES, VENUE_CODES, load_model, predict_text

sys.path.append('Keiba_AI_Models')
try:
    import keiba_system
    import pandas as pd
    import sqlite3
    import datetime
    V5_ENABLED = True
except ImportError:
    V5_ENABLED = False
    print("⚠️ Keiba_AI_Models のインポートに失敗したため、v5 APIは無効化されます。")

app = FastAPI(
    title="Tsuchiya Protocol-Omega API",
    description="JRA出馬表テキストから3着以内確率を予想するAPI",
    version="5.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# =============================================================================
# リクエスト・レスポンス定義
# =============================================================================

class CardInput(BaseModel):
    """JRA出馬表のテキスト"""
    text:  str = Field(..., max_length=500_000, description="JRA公式サイトの出馬表を貼り付けたテキスト（単勝オッズを含むこと）")
    venue: Optional[str] = Field(default=None, description="競馬場（東京 / tokyo）。省略時は出馬表から判定")


class CardPrediction(BaseModel):
    rank:             int
    mark:             str
    horse_number:     int
    horse_name:       str
    jockey:           str
    top3_probability: float
    rank_score:       float   # 同レース内での相対スコア（0〜100）


class CardResponse(BaseModel):
    venue:       str
    date:        str
    race_number: int
    race_name:   str
    horse_count: int
    warnings:    list[str]
    predictions: list[CardPrediction]


class HorsePrediction(BaseModel):
    horse_index:      int
    top3_probability: float
    rank_score:       float   # 同レース内での相対スコア（0〜100）


class PredictionResponse(BaseModel):
    venue:        str
    horse_count:  int
    predictions:  list[HorsePrediction]


class V5HorseInput(BaseModel):
    horse_number: int
    horse_name: str
    jockey: str
    trainer: str
    sire: str = "不明"
    broodmare_sire: str = "不明"
    horse_weight: float
    jockey_weight: float
    
class V5RaceInput(BaseModel):
    venue: str
    distance: int
    horses: list[V5HorseInput]

class V5LearnInput(BaseModel):
    venue: str
    distance: int
    results: list[dict] # {horse_number, horse_name, jockey, trainer, horse_weight, jockey_weight, actual_rank}

# =============================================================================
# エンドポイント
# =============================================================================

@app.post("/api/predict", response_model=CardResponse)
def predict_race(data: CardInput):
    """出馬表テキストを読み取り、各馬の3着以内確率を高い順に返す。"""
    try:
        info, df, notes = predict_text(data.text, data.venue)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))

    low, high = df['score'].min(), df['score'].max()
    return CardResponse(
        venue=info['venue'],
        date=info.get('date') or '',
        race_number=info.get('race_number') or 0,
        race_name=info.get('race_name') or '',
        horse_count=len(df),
        warnings=notes,
        predictions=[
            CardPrediction(
                rank=i + 1, mark=r['mark'], horse_number=int(r['number']), horse_name=r['name'],
                jockey=r['jockey_name'], top3_probability=float(r['score']),
                rank_score=float((r['score'] - low) / (high - low) * 100) if high > low else 50.0,
            )
            for i, r in df.iterrows()
        ],
    )


@app.get("/health")
def health_check():
    _, meta = load_model()
    return {"status": "healthy", "model": "jra_pooled", "trained_years": meta['years'],
            "feature_count": len(meta['features'])}


@app.get("/api/venues")
def list_venues():
    trained = set(load_model()[1]['venues'])
    return {
        "supported": list(ROMAN_VENUES),
        "without_training_data": [r for r, jp in ROMAN_VENUES.items() if VENUE_CODES[jp] not in trained],
    }


@app.post("/api/predict/v5", response_model=PredictionResponse)
def predict_v5(data: V5RaceInput):
    if not V5_ENABLED:
        raise HTTPException(status_code=500, detail="v5モデルが利用できません")
    
    records = []
    for h in data.horses:
        pwr = h.horse_weight / h.jockey_weight if h.jockey_weight > 0 else 0
        inertia = h.horse_weight * h.jockey_weight
        records.append({
            'distance': data.distance,
            'track_name': data.venue,
            'horse_number': h.horse_number,
            'horse_name': h.horse_name,
            'jockey': h.jockey,
            'trainer': h.trainer,
            'sire': h.sire,
            'broodmare_sire': h.broodmare_sire,
            'horse_weight': h.horse_weight,
            'jockey_weight': h.jockey_weight,
            'pwr': pwr,
            'inertia': inertia
        })
        
    df_race = pd.DataFrame(records)
    df_encoded = keiba_system.encoder.fit_transform(df_race, is_train=False)
    darkness = keiba_system.predict_darkness(df_encoded)
    
    predictions = []
    for i, score in enumerate(darkness):
        predictions.append(
            HorsePrediction(
                horse_index=i,
                top3_probability=float(score),
                rank_score=float(score * 100)
            )
        )
        
    return PredictionResponse(
        venue=data.venue,
        horse_count=len(data.horses),
        predictions=predictions
    )


@app.post("/api/learn/v5")
def learn_v5(data: V5LearnInput):
    if not V5_ENABLED:
        raise HTTPException(status_code=500, detail="v5モデルが利用できません")
    
    records = []
    today = datetime.datetime.now().strftime('%Y年%m月%d日')
    for r in data.results:
        horse_weight = float(r.get('horse_weight', 480))
        jockey_weight = float(r.get('jockey_weight', 55))
        pwr = horse_weight / jockey_weight if jockey_weight > 0 else 0
        inertia = horse_weight * jockey_weight
        
        records.append((
            today, data.venue, 1, data.distance,
            int(r.get('horse_number', 0)), str(r.get('horse_name', '不明')), 
            str(r.get('jockey', '不明')), str(r.get('trainer', '不明')),
            '不明', '不明', horse_weight, jockey_weight,
            pwr, inertia, 0.0,
            int(r.get('actual_rank', 99)), 0.0, 1
        ))
        
    try:
        conn = sqlite3.connect(keiba_system.DB_PATH)
        conn.executemany('''
            INSERT INTO training_logs (
                date, track_name, race_num, distance,
                horse_number, horse_name, jockey, trainer,
                sire, broodmare_sire, horse_weight, jockey_weight,
                pwr, inertia, darkness_score,
                actual_rank, actual_time, is_truth
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ''', records)
        conn.commit()
        conn.close()
        
        # キック
        keiba_system.full_retraining()
        return {"status": "success", "message": "v5 full_retraining completed."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# =============================================================================
# ローカル起動
# =============================================================================
if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
