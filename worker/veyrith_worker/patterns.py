"""Rule-based price-action pattern detection.

Each detector returns a list of {"key", "name", "detail", "bias", "date"} dicts where
bias is "positive" | "negative" | "neutral". These are factual observations, not advice.
"""
from __future__ import annotations

from typing import List, Tuple

import numpy as np
import pandas as pd


def _fmt_date(ts) -> str:
    return pd.Timestamp(ts).strftime("%-d %b %Y")


def swing_points(series: pd.Series, window: int = 5, kind: str = "low") -> List[Tuple[pd.Timestamp, float]]:
    """Local extrema: a bar lower (or higher) than `window` bars on each side."""
    vals = series.to_numpy()
    pts = []
    for i in range(window, len(vals) - window):
        seg = vals[i - window: i + window + 1]
        if kind == "low" and vals[i] == seg.min():
            pts.append((series.index[i], float(vals[i])))
        elif kind == "high" and vals[i] == seg.max():
            pts.append((series.index[i], float(vals[i])))
    return pts


def detect(bars: pd.DataFrame, ind: pd.DataFrame) -> List[dict]:
    found: List[dict] = []
    if len(bars) < 60:
        return found
    o, h, l, c, v = (bars[k] for k in ("open", "high", "low", "close", "volume"))
    last, prev = bars.index[-1], bars.index[-2]

    # Swing structure over the last ~120 sessions
    recent = bars.iloc[-120:]
    lows = swing_points(recent["low"], kind="low")[-3:]
    highs = swing_points(recent["high"], kind="high")[-3:]
    if len(lows) == 3 and lows[0][1] < lows[1][1] < lows[2][1]:
        found.append({"key": "higher_lows", "name": "Higher lows",
                      "detail": f"Three rising swing lows since {_fmt_date(lows[0][0])}",
                      "bias": "positive", "date": lows[2][0]})
    if len(highs) == 3 and highs[0][1] > highs[1][1] > highs[2][1]:
        found.append({"key": "lower_highs", "name": "Lower highs",
                      "detail": f"Three falling swing highs since {_fmt_date(highs[0][0])}",
                      "bias": "negative", "date": highs[2][0]})

    # Inside bar (today's range within yesterday's)
    if h[last] <= h[prev] and l[last] >= l[prev]:
        found.append({"key": "inside_bar", "name": "Inside bar",
                      "detail": f"{_fmt_date(last)} · range inside prior session",
                      "bias": "neutral", "date": last})

    # Engulfing candles
    body_prev, body_last = c[prev] - o[prev], c[last] - o[last]
    if body_prev < 0 < body_last and o[last] <= c[prev] and c[last] >= o[prev]:
        found.append({"key": "bullish_engulfing", "name": "Bullish engulfing",
                      "detail": f"{_fmt_date(last)} · body engulfs prior down candle",
                      "bias": "positive", "date": last})
    if body_prev > 0 > body_last and o[last] >= c[prev] and c[last] <= o[prev]:
        found.append({"key": "bearish_engulfing", "name": "Bearish engulfing",
                      "detail": f"{_fmt_date(last)} · body engulfs prior up candle",
                      "bias": "negative", "date": last})

    # Streak relative to the 50-day average
    above = (c > ind["sma50"]).dropna()
    if len(above):
        state = bool(above.iloc[-1])
        flips = np.flatnonzero(above.to_numpy() != state)
        streak = len(above) - (flips[-1] + 1 if len(flips) else 0)
        if streak >= 10:
            found.append({"key": "sma50_streak", "name": f"{'Above' if state else 'Below'} 50-DMA",
                          "detail": f"{streak} consecutive sessions",
                          "bias": "positive" if state else "negative", "date": last})

    # Golden / death cross in the last 20 sessions
    diff = (ind["sma50"] - ind["sma200"]).dropna()
    if len(diff) > 21:
        sign = np.sign(diff.iloc[-21:])
        changes = sign.diff().fillna(0)
        if (changes > 0).any():
            d = changes[changes > 0].index[-1]
            found.append({"key": "golden_cross", "name": "Golden cross",
                          "detail": f"50-DMA crossed above 200-DMA on {_fmt_date(d)}",
                          "bias": "positive", "date": d})
        if (changes < 0).any():
            d = changes[changes < 0].index[-1]
            found.append({"key": "death_cross", "name": "Death cross",
                          "detail": f"50-DMA crossed below 200-DMA on {_fmt_date(d)}",
                          "bias": "negative", "date": d})

    # 52-week extremes
    yr = bars.iloc[-252:]
    hi52, lo52 = yr["high"].max(), yr["low"].min()
    if c[last] >= hi52 * 0.97:
        found.append({"key": "near_52w_high", "name": "Near 52-week high",
                      "detail": f"Within {((hi52 / c[last]) - 1) * 100:.1f}% of {hi52:,.2f}",
                      "bias": "positive", "date": last})
    if c[last] <= lo52 * 1.03:
        found.append({"key": "near_52w_low", "name": "Near 52-week low",
                      "detail": f"Within {((c[last] / lo52) - 1) * 100:.1f}% of {lo52:,.2f}",
                      "bias": "negative", "date": last})

    # Volume spike
    vs = ind["vol_sma20"].iloc[-1]
    if vs and v[last] > 2 * vs:
        found.append({"key": "volume_spike", "name": "Volume spike",
                      "detail": f"{v[last] / vs:.1f}× the 20-day average volume",
                      "bias": "neutral", "date": last})

    # Bollinger squeeze: band width at a 120-session low
    width = ((ind["bb_upper"] - ind["bb_lower"]) / ind["sma20"]).dropna()
    if len(width) > 120 and width.iloc[-1] <= width.iloc[-120:].min() * 1.02:
        found.append({"key": "bb_squeeze", "name": "Volatility squeeze",
                      "detail": "Bollinger band width at a 6-month low",
                      "bias": "neutral", "date": last})

    for p in found:
        p["date"] = pd.Timestamp(p["date"]).date().isoformat()
    return found
