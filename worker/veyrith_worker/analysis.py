"""Builds the per-stock snapshot: the computed facts the UI and the AI analyst read."""
from __future__ import annotations

from typing import Optional

import pandas as pd

from . import patterns as pat


def _r(x, nd=2) -> Optional[float]:
    return None if x is None or pd.isna(x) else round(float(x), nd)


def _ret(c: pd.Series, n: int) -> Optional[float]:
    return _r((c.iloc[-1] / c.iloc[-1 - n] - 1) * 100) if len(c) > n else None


def classify_trend(close, sma50, sma200) -> str:
    if pd.isna(sma50) or pd.isna(sma200):
        return "Insufficient data"
    if close > sma50 > sma200:
        return "Uptrend"
    if close < sma50 < sma200:
        return "Downtrend"
    return "Mixed"


def classify_momentum(rsi) -> str:
    if pd.isna(rsi):
        return "Insufficient data"
    if rsi >= 70:
        return "Overbought"
    if rsi >= 55:
        return "Firm"
    if rsi > 45:
        return "Neutral"
    if rsi > 30:
        return "Weak"
    return "Oversold"


def build_snapshot(symbol: str, bars: pd.DataFrame, ind: pd.DataFrame) -> dict:
    c, h, l, v = bars["close"], bars["high"], bars["low"], bars["volume"]
    last = ind.iloc[-1]
    close, prev = float(c.iloc[-1]), float(c.iloc[-2])

    # Volatility regime: ATR% vs its own 1-year median
    atr_pct = (ind["atr14"] / c * 100)
    atr_now = atr_pct.iloc[-1]
    atr_med = atr_pct.iloc[-252:].median()
    ratio = atr_now / atr_med if atr_med else 1
    vol_state = "Elevated" if ratio > 1.3 else "Compressed" if ratio < 0.8 else "Normal"

    # Up-day vs down-day volume, last 20 sessions
    chg = c.diff().iloc[-20:]
    vol20 = v.iloc[-20:]
    up_v, dn_v = vol20[chg > 0].sum(), vol20[chg < 0].sum()
    ud_ratio = float(up_v / dn_v) if dn_v else None
    if ud_ratio is None:
        volume_state = "Accumulation"
    else:
        volume_state = "Accumulation" if ud_ratio > 1.2 else "Distribution" if ud_ratio < 0.8 else "Balanced"

    # Support / resistance from swing points over ~6 months
    recent = bars.iloc[-130:]
    lows = [p for _, p in pat.swing_points(recent["low"], kind="low") if p < close]
    highs = [p for _, p in pat.swing_points(recent["high"], kind="high") if p > close]
    support = max(lows) if lows else float(l.iloc[-60:].min())
    resistance = min(highs) if highs else float(h.iloc[-252:].max())

    yr = bars.iloc[-252:]
    trend = classify_trend(close, last["sma50"], last["sma200"])
    momentum = classify_momentum(last["rsi14"])
    macd_state = "above signal" if last["macd"] > last["macd_signal"] else "below signal"

    signals = [
        {"key": "trend", "name": "Trend", "state": trend,
         "detail": "Close vs 50-DMA vs 200-DMA"},
        {"key": "momentum", "name": "Momentum", "state": momentum,
         "detail": f"RSI 14 at {last['rsi14']:.1f} · MACD {macd_state}"},
        {"key": "volatility", "name": "Volatility", "state": vol_state,
         "detail": f"ATR 14 ₹{last['atr14']:.2f} ({atr_now:.1f}% of price)"},
        {"key": "volume", "name": "Volume", "state": volume_state,
         "detail": f"20D up/down volume {ud_ratio:.2f}×" if ud_ratio else "20D: no down days"},
    ]

    return {
        "symbol": symbol,
        "as_of": bars.index[-1].date().isoformat(),
        "last_close": _r(close),
        "change": _r(close - prev),
        "change_pct": _r((close / prev - 1) * 100),
        "trend": trend,
        "momentum": momentum,
        "volatility": vol_state,
        "volume_state": volume_state,
        "support": _r(support),
        "resistance": _r(resistance),
        "signals": signals,
        "patterns": pat.detect(bars, ind),
        "stats": {
            "high_52w": _r(yr["high"].max()),
            "low_52w": _r(yr["low"].min()),
            "ret_1w": _ret(c, 5), "ret_1m": _ret(c, 21), "ret_3m": _ret(c, 63),
            "ret_6m": _ret(c, 126), "ret_1y": _ret(c, 252),
            "avg_volume_20d": _r(last["vol_sma20"], 0),
            "atr_pct": _r(atr_now),
            "rsi14": _r(last["rsi14"]),
            "sma20": _r(last["sma20"]), "sma50": _r(last["sma50"]), "sma200": _r(last["sma200"]),
            "dist_sma50_pct": _r((close / last["sma50"] - 1) * 100) if not pd.isna(last["sma50"]) else None,
            "dist_sma200_pct": _r((close / last["sma200"] - 1) * 100) if not pd.isna(last["sma200"]) else None,
            "updown_volume_ratio": _r(ud_ratio),
        },
    }
