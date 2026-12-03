"""Starter strategies. Mirrored in web/src/lib/strategyTemplates.ts."""

TEMPLATES = {
    "trend_pullback": {
        "name": "Trend pullback",
        "description": "Buy dips toward the 50-DMA inside a long-term uptrend when RSI turns back up; take profit when RSI gets overbought.",
        "entry": {"all": [
            {"left": {"ind": "close"}, "op": ">", "right": {"ind": "sma", "period": 200}},
            {"left": {"ind": "close"}, "op": "<", "right": {"ind": "sma", "period": 50, "mult": 1.03}},
            {"left": {"ind": "rsi", "period": 14}, "op": "crosses_above", "right": {"value": 40}},
        ]},
        "exit": {"any": [
            {"left": {"ind": "rsi", "period": 14}, "op": "crosses_above", "right": {"value": 70}},
        ]},
        "stop": {"type": "atr", "mult": 2.0, "period": 14, "trail": False},
        "target": None,
        "time_stop": 40,
        "sizing": {"risk_pct": 1.0, "max_positions": 8, "max_position_pct": 20},
        "rank": {"by": {"ind": "roc", "period": 63}, "order": "desc"},
    },
    "breakout": {
        "name": "52-week breakout",
        "description": "Buy closes above the prior 52-week high on above-average volume; trail a 3×ATR stop.",
        "entry": {"all": [
            {"left": {"ind": "close"}, "op": ">", "right": {"ind": "highest", "period": 252}},
            {"left": {"ind": "volume"}, "op": ">", "right": {"ind": "vol_sma", "period": 20, "mult": 1.5}},
        ]},
        "exit": None,
        "stop": {"type": "atr", "mult": 3.0, "period": 14, "trail": True},
        "target": None,
        "time_stop": None,
        "sizing": {"risk_pct": 1.0, "max_positions": 8, "max_position_pct": 20},
        "rank": {"by": {"ind": "roc", "period": 126}, "order": "desc"},
    },
    "rsi_reversion": {
        "name": "RSI mean reversion",
        "description": "Buy short-term oversold readings in stocks above their 200-DMA; exit on the bounce.",
        "entry": {"all": [
            {"left": {"ind": "close"}, "op": ">", "right": {"ind": "sma", "period": 200}},
            {"left": {"ind": "rsi", "period": 2}, "op": "<", "right": {"value": 10}},
        ]},
        "exit": {"any": [
            {"left": {"ind": "close"}, "op": ">", "right": {"ind": "sma", "period": 5}},
        ]},
        "stop": {"type": "pct", "value": 8.0, "trail": False},
        "target": None,
        "time_stop": 10,
        "sizing": {"risk_pct": 1.0, "max_positions": 6, "max_position_pct": 20},
        "rank": {"by": {"ind": "rsi", "period": 2}, "order": "asc"},
    },
    "golden_cross": {
        "name": "Golden cross",
        "description": "Buy when the 50-DMA crosses above the 200-DMA; exit on the reverse cross.",
        "entry": {"all": [
            {"left": {"ind": "sma", "period": 50}, "op": "crosses_above", "right": {"ind": "sma", "period": 200}},
        ]},
        "exit": {"any": [
            {"left": {"ind": "sma", "period": 50}, "op": "crosses_below", "right": {"ind": "sma", "period": 200}},
        ]},
        "stop": {"type": "pct", "value": 15.0, "trail": False},
        "target": None,
        "time_stop": None,
        "sizing": {"risk_pct": 2.0, "max_positions": 10, "max_position_pct": 15},
        "rank": {"by": {"ind": "roc", "period": 63}, "order": "desc"},
    },
}
