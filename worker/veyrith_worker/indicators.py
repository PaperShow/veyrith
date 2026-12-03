"""Technical indicators, computed deterministically with pandas (no LLM involvement)."""
from __future__ import annotations

import pandas as pd

INDICATOR_COLUMNS = [
    "sma20", "sma50", "sma200", "ema20",
    "rsi14", "macd", "macd_signal", "macd_hist",
    "atr14", "bb_upper", "bb_lower", "vol_sma20",
]


def _wilder(series: pd.Series, period: int) -> pd.Series:
    return series.ewm(alpha=1 / period, adjust=False, min_periods=period).mean()


def compute(bars: pd.DataFrame) -> pd.DataFrame:
    """Return a DataFrame (same index as bars) with INDICATOR_COLUMNS."""
    c, h, l, v = bars["close"], bars["high"], bars["low"], bars["volume"]
    out = pd.DataFrame(index=bars.index)

    out["sma20"] = c.rolling(20).mean()
    out["sma50"] = c.rolling(50).mean()
    out["sma200"] = c.rolling(200).mean()
    out["ema20"] = c.ewm(span=20, adjust=False, min_periods=20).mean()

    delta = c.diff()
    avg_gain = _wilder(delta.clip(lower=0), 14)
    avg_loss = _wilder(-delta.clip(upper=0), 14)
    rs = avg_gain / avg_loss
    out["rsi14"] = 100 - 100 / (1 + rs)
    out.loc[avg_loss == 0, "rsi14"] = 100.0

    ema12 = c.ewm(span=12, adjust=False, min_periods=12).mean()
    ema26 = c.ewm(span=26, adjust=False, min_periods=26).mean()
    out["macd"] = ema12 - ema26
    out["macd_signal"] = out["macd"].ewm(span=9, adjust=False, min_periods=9).mean()
    out["macd_hist"] = out["macd"] - out["macd_signal"]

    prev_close = c.shift(1)
    tr = pd.concat([h - l, (h - prev_close).abs(), (l - prev_close).abs()], axis=1).max(axis=1)
    out["atr14"] = _wilder(tr, 14)

    std20 = c.rolling(20).std(ddof=0)
    out["bb_upper"] = out["sma20"] + 2 * std20
    out["bb_lower"] = out["sma20"] - 2 * std20

    out["vol_sma20"] = v.rolling(20).mean()
    return out
