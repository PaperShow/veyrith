"""Risk profiles: named limit sets. Percentages are in percent (1.0 = 1%)."""
from __future__ import annotations

from dataclasses import asdict, dataclass, fields
from typing import Any, Dict, Optional


class ProfileError(ValueError):
    pass


@dataclass(frozen=True)
class RiskProfile:
    risk_per_trade_pct: float = 1.0      # (entry − stop) × qty ≤ this % of equity        -> resize
    max_position_pct: float = 20.0       # one stock ≤ this % of equity                  -> resize
    max_open_positions: int = 8          # per deployment                                -> reject
    max_sector_pct: float = 35.0         # one sector ≤ this % of equity                 -> reject
    max_gross_pct: float = 100.0         # invested ≤ this % of equity (cash, no leverage) -> reject
    daily_loss_pct: float = 2.0          # day's loss (realised + marked) beyond this    -> no entries that day
    max_drawdown_pct: float = 15.0       # from peak equity                              -> pause + alert
    failure_dd_mult: float = 1.5         # drawdown beyond this × backtest max drawdown  -> pause + alert
    failure_window: int = 30             # trades in the rolling expectancy check        -> pause + alert
    liquidity_pct: float = 1.0           # order ≤ this % of 20-day average traded value -> resize
    price_band_pct: float = 10.0         # intended price within ± this % of last close  -> reject
    circuit_pct: float = 20.0            # signal-day move beyond this looks like a bad tick -> reject

    LIMITS = {
        "risk_per_trade_pct": (0.05, 5.0), "max_position_pct": (1.0, 100.0), "max_open_positions": (1, 50),
        "max_sector_pct": (5.0, 100.0), "max_gross_pct": (5.0, 100.0), "daily_loss_pct": (0.1, 20.0),
        "max_drawdown_pct": (1.0, 60.0), "failure_dd_mult": (1.0, 5.0), "failure_window": (10, 200),
        "liquidity_pct": (0.01, 20.0), "price_band_pct": (1.0, 30.0), "circuit_pct": (5.0, 40.0),
    }

    @classmethod
    def from_dict(cls, d: Optional[Dict[str, Any]]) -> "RiskProfile":
        d = d or {}
        out: Dict[str, Any] = {}
        for f in fields(cls):
            if f.name not in d or d[f.name] is None:
                continue
            v = d[f.name]
            if not isinstance(v, (int, float)) or isinstance(v, bool):
                raise ProfileError(f"{f.name} must be a number")
            lo, hi = cls.LIMITS[f.name]
            if not lo <= v <= hi:
                raise ProfileError(f"{f.name} must be between {lo} and {hi}")
            out[f.name] = int(v) if f.type in ("int", int) else float(v)
        return cls(**out)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)
