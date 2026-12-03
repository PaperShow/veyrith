"""Indian equity-delivery transaction costs (NSE). Defaults: verify against your broker's current rates."""
from __future__ import annotations

from dataclasses import asdict, dataclass, fields
from typing import Dict, Optional


@dataclass
class CostModel:
    brokerage_pct: float = 0.0       # % of order value (0 = Zerodha delivery)
    brokerage_cap: float = 20.0      # ₹ cap per order when brokerage_pct > 0
    stt_pct: float = 0.1             # buy + sell
    exchange_pct: float = 0.00297    # NSE transaction charge
    sebi_pct: float = 0.0001         # ₹10 per crore
    stamp_pct: float = 0.015         # buy only
    gst_pct: float = 18.0            # on brokerage + exchange + SEBI
    dp_charge: float = 15.93         # ₹ per stock per sell (incl. GST)
    slippage_bps: float = 5.0        # applied to fill prices, both sides

    @classmethod
    def from_dict(cls, d: Optional[dict]) -> "CostModel":
        d = d or {}
        names = {f.name for f in fields(cls)}
        clean = {}
        for k, v in d.items():
            if k in names and isinstance(v, (int, float)) and not isinstance(v, bool):
                if v < 0 or v > (1000 if k in ("brokerage_cap", "dp_charge") else 100):
                    raise ValueError(f"Cost setting {k} out of range")
                clean[k] = float(v)
        return cls(**clean)

    def to_dict(self) -> dict:
        return asdict(self)

    def zero(self) -> "CostModel":
        return CostModel(**{f.name: 0.0 for f in fields(self)})

    def _common(self, value: float) -> Dict[str, float]:
        brokerage = min(value * self.brokerage_pct / 100, self.brokerage_cap) if self.brokerage_pct else 0.0
        exchange = value * self.exchange_pct / 100
        sebi = value * self.sebi_pct / 100
        return {
            "brokerage": brokerage,
            "stt": value * self.stt_pct / 100,
            "exchange": exchange,
            "sebi": sebi,
            "gst": (brokerage + exchange + sebi) * self.gst_pct / 100,
        }

    def buy(self, value: float) -> Dict[str, float]:
        c = self._common(value)
        c["stamp"] = value * self.stamp_pct / 100
        return c

    def sell(self, value: float) -> Dict[str, float]:
        c = self._common(value)
        c["dp"] = self.dp_charge
        return c

    @property
    def slip(self) -> float:
        return self.slippage_bps / 10_000
