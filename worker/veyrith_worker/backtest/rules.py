"""Strategy rules -> boolean signal series.

Everything here uses only data up to and including each bar (no look-ahead). Breakout
levels (`highest`/`lowest`) use the *previous* n sessions so today's bar can break them.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

OPERANDS = {
    # name: (needs period, default period)
    "open": (False, None), "high": (False, None), "low": (False, None),
    "close": (False, None), "volume": (False, None),
    "sma": (True, 50), "ema": (True, 20), "rsi": (True, 14), "atr": (True, 14),
    "roc": (True, 63), "vol_sma": (True, 20), "bb_upper": (True, 20), "bb_lower": (True, 20),
    "macd": (False, None), "macd_signal": (False, None),
    "highest": (True, 20), "lowest": (True, 20),
    # M3: events and news (see Evaluator.extra)
    "days_to_results": (False, None), "days_since_results": (False, None), "days_since_ex_div": (False, None),
    "sentiment": (True, 5), "news_count": (True, 3),
}
EVENT_OPERANDS = {"days_to_results", "days_since_results", "days_since_ex_div"}
NEWS_OPERANDS = {"sentiment", "news_count"}
# Results dates are usually announced 1–3 weeks ahead, but the legal minimum notice is short.
# "Days to results" only counts down within this many sessions, to limit look-ahead.
MAX_DAYS_TO_RESULTS = 10
# Value for "no event within range / none yet", so "days_to_results > 3" reads naturally (true when far away).
FAR = 999.0
OPS = {">", "<", ">=", "<=", "crosses_above", "crosses_below"}
MAX_PERIOD = 400


class RuleError(ValueError):
    pass


# ---------------------------------------------------------------- validation

def _check_operand(spec: Any, where: str) -> None:
    if isinstance(spec, (int, float)) and not isinstance(spec, bool):
        return
    if not isinstance(spec, dict):
        raise RuleError(f"{where}: operand must be an object or a number")
    if "value" in spec:
        if not isinstance(spec["value"], (int, float)) or isinstance(spec["value"], bool):
            raise RuleError(f"{where}: value must be a number")
        return
    ind = spec.get("ind")
    if ind not in OPERANDS:
        raise RuleError(f"{where}: unknown indicator {ind!r}")
    if OPERANDS[ind][0]:
        p = spec.get("period", OPERANDS[ind][1])
        if not isinstance(p, int) or not 1 <= p <= MAX_PERIOD:
            raise RuleError(f"{where}: period must be an integer 1–{MAX_PERIOD}")
    if "mult" in spec and (not isinstance(spec["mult"], (int, float)) or spec["mult"] <= 0):
        raise RuleError(f"{where}: mult must be a positive number")


def _check_group(g: Any, where: str, required: bool) -> None:
    if g is None and not required:
        return
    if not isinstance(g, dict) or not ({"all", "any"} & set(g)):
        raise RuleError(f"{where}: expected {{\"all\": [...]}} or {{\"any\": [...]}}")
    conds = g.get("all", g.get("any"))
    if not isinstance(conds, list) or (required and not conds):
        raise RuleError(f"{where}: needs at least one condition")
    if len(conds) > 12:
        raise RuleError(f"{where}: at most 12 conditions")
    for i, c in enumerate(conds):
        w = f"{where} condition {i + 1}"
        if not isinstance(c, dict):
            raise RuleError(f"{w}: must be an object")
        if c.get("op") not in OPS:
            raise RuleError(f"{w}: unknown operator {c.get('op')!r}")
        _check_operand(c.get("left"), f"{w} left side")
        _check_operand(c.get("right"), f"{w} right side")
        n = c.get("for", 1)
        if not isinstance(n, int) or not 1 <= n <= 50:
            raise RuleError(f"{w}: 'for' must be 1–50 sessions")


def validate(defn: Dict[str, Any]) -> None:
    """Raise RuleError with a human-readable message if the definition is invalid."""
    if not isinstance(defn, dict):
        raise RuleError("definition must be an object")
    _check_group(defn.get("entry"), "Entry", required=True)
    _check_group(defn.get("exit"), "Exit", required=False)
    stop = defn.get("stop")
    if stop is not None:
        if stop.get("type") not in ("atr", "pct"):
            raise RuleError("Stop: type must be 'atr' or 'pct'")
        key = "mult" if stop["type"] == "atr" else "value"
        if not isinstance(stop.get(key), (int, float)) or stop[key] <= 0:
            raise RuleError(f"Stop: {key} must be a positive number")
    tgt = defn.get("target")
    if tgt is not None:
        if tgt.get("type") not in ("r", "pct") or not isinstance(tgt.get("value"), (int, float)) or tgt["value"] <= 0:
            raise RuleError("Target: needs type 'r' or 'pct' and a positive value")
    ts = defn.get("time_stop")
    if ts is not None and (not isinstance(ts, int) or not 1 <= ts <= 500):
        raise RuleError("Time stop must be 1–500 sessions")
    if stop is None and tgt is None and not defn.get("exit") and ts is None:
        raise RuleError("Add at least one way to exit: an exit rule, stop, target or time stop")
    s = defn.get("sizing") or {}
    rp, mp, mx = s.get("risk_pct", 1.0), s.get("max_positions", 8), s.get("max_position_pct", 20)
    if not (0 < rp <= 10):
        raise RuleError("Sizing: risk per trade must be between 0 and 10%")
    if not (isinstance(mp, int) and 1 <= mp <= 50):
        raise RuleError("Sizing: max positions must be 1–50")
    if not (0 < mx <= 100):
        raise RuleError("Sizing: max position size must be between 0 and 100%")
    # Without a stop there is no per-share risk, so sizing uses max_position_pct alone.
    rank = defn.get("rank")
    if rank is not None:
        _check_operand(rank.get("by"), "Rank")
        if rank.get("order", "desc") not in ("asc", "desc"):
            raise RuleError("Rank: order must be 'asc' or 'desc'")


# ---------------------------------------------------------------- computation

def _wilder(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(alpha=1 / n, adjust=False, min_periods=n).mean()


def _rsi(c: pd.Series, n: int) -> pd.Series:
    d = c.diff()
    g, l = _wilder(d.clip(lower=0), n), _wilder(-d.clip(upper=0), n)
    r = 100 - 100 / (1 + g / l)
    return r.where(l != 0, 100.0)


def atr(df: pd.DataFrame, n: int = 14) -> pd.Series:
    pc = df["close"].shift(1)
    tr = pd.concat([df["high"] - df["low"], (df["high"] - pc).abs(), (df["low"] - pc).abs()], axis=1).max(axis=1)
    return _wilder(tr, n)


def uses(defn: Dict[str, Any], names: set) -> bool:
    """True if any condition or the ranking uses one of these operands."""
    def ops(o):
        return isinstance(o, dict) and o.get("ind") in names
    for key in ("entry", "exit"):
        g = defn.get(key) or {}
        for c in g.get("all", g.get("any", [])):
            if ops(c.get("left")) or ops(c.get("right")):
                return True
    return ops((defn.get("rank") or {}).get("by"))


def _sessions_between(index: pd.DatetimeIndex, dates: List[pd.Timestamp]) -> tuple:
    """For each bar: sessions since the last date on/before it, and until the next date on/after it."""
    n = len(index)
    since = np.full(n, np.nan)
    until = np.full(n, np.nan)
    if not dates:
        return since, until
    pos = np.array(sorted(set(int(index.searchsorted(d)) for d in dates)))  # first bar on/after each date
    pos = pos[pos < n]
    beyond = [d for d in dates if d > index[-1]]
    i = np.arange(n)
    if len(pos):
        k = np.searchsorted(pos, i, side="right") - 1          # last event bar <= i
        has_prev = k >= 0
        since[has_prev] = i[has_prev] - pos[k[has_prev]]
        j = np.searchsorted(pos, i, side="left")                # first event bar >= i
        has_next = j < len(pos)
        until[has_next] = pos[j[has_next]] - i[has_next]
    else:
        has_next = np.zeros(n, dtype=bool)
    if beyond:  # next date after the last bar: count business days ahead
        extra = int(np.busday_count(index[-1].date(), min(beyond).date()))
        until[~has_next] = (n - 1 - i[~has_next]) + extra
    return since, until


class Evaluator:
    """Computes operands for one symbol's bars, caching each series.

    `extra` carries M3 data for this symbol: {"results": [Timestamp], "ex_div": [Timestamp],
    "news": DataFrame(index=session date, columns score_sum, scored, count), "news_start": Timestamp}.
    """

    def __init__(self, df: pd.DataFrame, extra: Optional[Dict[str, Any]] = None):
        self.df = df
        self.extra = extra or {}
        self._cache: Dict[tuple, pd.Series] = {}

    def operand(self, spec: Any) -> pd.Series:
        if isinstance(spec, (int, float)):
            spec = {"value": spec}
        if "value" in spec:
            return pd.Series(float(spec["value"]), index=self.df.index)
        ind = spec["ind"]
        period = spec.get("period", OPERANDS[ind][1])
        k = spec.get("k", 2.0)
        key = (ind, period, k)
        if key not in self._cache:
            self._cache[key] = self._compute(ind, period, k)
        s = self._cache[key]
        mult = spec.get("mult")
        return s * mult if mult not in (None, 1, 1.0) else s

    def _compute(self, ind: str, p: Optional[int], k: float) -> pd.Series:
        df = self.df
        c = df["close"]
        if ind in ("open", "high", "low", "close", "volume"):
            return df[ind].astype(float)
        if ind == "sma":
            return c.rolling(p).mean()
        if ind == "ema":
            return c.ewm(span=p, adjust=False, min_periods=p).mean()
        if ind == "rsi":
            return _rsi(c, p)
        if ind == "atr":
            return atr(df, p)
        if ind == "roc":
            return c.pct_change(p) * 100
        if ind == "vol_sma":
            return df["volume"].astype(float).rolling(p).mean()
        if ind in ("bb_upper", "bb_lower"):
            m, sd = c.rolling(p).mean(), c.rolling(p).std(ddof=0)
            return m + k * sd if ind == "bb_upper" else m - k * sd
        if ind in ("macd", "macd_signal"):
            macd = c.ewm(span=12, adjust=False, min_periods=12).mean() - c.ewm(span=26, adjust=False, min_periods=26).mean()
            return macd if ind == "macd" else macd.ewm(span=9, adjust=False, min_periods=9).mean()
        if ind == "highest":
            return df["high"].rolling(p).max().shift(1)
        if ind == "lowest":
            return df["low"].rolling(p).min().shift(1)
        if ind in EVENT_OPERANDS:
            key = "results" if "results" in ind else "ex_div"
            since, until = _sessions_between(df.index, self.extra.get(key, []))
            if ind == "days_to_results":
                until[np.isnan(until) | (until > MAX_DAYS_TO_RESULTS)] = FAR
                return pd.Series(until, index=df.index)
            since[np.isnan(since)] = FAR
            return pd.Series(since, index=df.index)
        if ind in NEWS_OPERANDS:
            news = self.extra.get("news")
            start = self.extra.get("news_start")
            if news is None or start is None:
                return pd.Series(np.nan, index=df.index)
            daily = news.reindex(df.index).fillna(0.0)
            if ind == "news_count":
                out = daily["count"].rolling(p).sum()
            else:
                scored = daily["scored"].rolling(p).sum()
                out = daily["score_sum"].rolling(p).sum() / scored.where(scored > 0)
            # No data before collection started: unknown, not "no news"
            return out.where(df.index >= start + pd.tseries.offsets.BDay(p - 1))
        raise RuleError(f"unknown indicator {ind}")

    def condition(self, cond: Dict[str, Any]) -> pd.Series:
        l, r = self.operand(cond["left"]), self.operand(cond["right"])
        op = cond["op"]
        valid = l.notna() & r.notna()
        if op == ">":
            out = l > r
        elif op == "<":
            out = l < r
        elif op == ">=":
            out = l >= r
        elif op == "<=":
            out = l <= r
        elif op == "crosses_above":
            out = (l > r) & (l.shift(1) <= r.shift(1))
        else:  # crosses_below
            out = (l < r) & (l.shift(1) >= r.shift(1))
        out = (out & valid).astype(bool)
        n = cond.get("for", 1)
        if n > 1:
            out = out.astype(int).rolling(n).sum().eq(n)
        return out.fillna(False).astype(bool)

    def group(self, g: Optional[Dict[str, Any]]) -> pd.Series:
        if not g:
            return pd.Series(False, index=self.df.index)
        conds: List[Dict[str, Any]] = g.get("all", g.get("any", []))
        if not conds:
            return pd.Series(False, index=self.df.index)
        series = [self.condition(c) for c in conds]
        out = series[0]
        for s in series[1:]:
            out = (out & s) if "all" in g else (out | s)
        return out


def signals(df: pd.DataFrame, defn: Dict[str, Any], extra: Optional[Dict[str, Any]] = None) -> Dict[str, pd.Series]:
    """Entry/exit booleans, ATR for stops/trailing, and the ranking score for one symbol."""
    ev = Evaluator(df, extra)
    stop = defn.get("stop") or {}
    atr_period = stop.get("period", 14) if stop.get("type") == "atr" else 14
    rank = defn.get("rank") or {"by": {"ind": "roc", "period": 63}, "order": "desc"}
    score = ev.operand(rank["by"])
    if rank.get("order", "desc") == "asc":
        score = -score
    return {
        "entry": ev.group(defn["entry"]),
        "exit": ev.group(defn.get("exit")),
        "atr": atr(df, atr_period),
        "score": score.replace([np.inf, -np.inf], np.nan),
    }
