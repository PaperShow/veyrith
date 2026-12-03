// Strategy definition format — see docs/milestone-2-strategy-lab.md §4.
// Templates mirror worker/veyrith_worker/backtest/templates.py.

export type Ind =
  | "open" | "high" | "low" | "close" | "volume"
  | "sma" | "ema" | "rsi" | "atr" | "roc" | "vol_sma" | "bb_upper" | "bb_lower"
  | "macd" | "macd_signal" | "highest" | "lowest"
  | "days_to_results" | "days_since_results" | "days_since_ex_div" | "sentiment" | "news_count";

export type Operand = { ind: Ind; period?: number; mult?: number; k?: number } | { value: number };
export type Op = ">" | "<" | ">=" | "<=" | "crosses_above" | "crosses_below";

export interface Condition {
  left: Operand;
  op: Op;
  right: Operand;
  for?: number;
}

export type Group = { all: Condition[] } | { any: Condition[] };

export interface StrategyDefinition {
  name: string;
  description?: string;
  entry: { all: Condition[] };
  exit: { any: Condition[] } | null;
  stop: { type: "atr"; mult: number; period?: number; trail?: boolean } | { type: "pct"; value: number; trail?: boolean } | null;
  target: { type: "r" | "pct"; value: number } | null;
  time_stop: number | null;
  sizing: { risk_pct: number; max_positions: number; max_position_pct: number };
  rank?: { by: Operand; order: "asc" | "desc" } | null;
}

export interface RunSettings {
  start: string;
  end: string | null;
  capital: number;
  costs: { slippage_bps: number; brokerage_pct: number; brokerage_cap: number };
  walk_forward: { enabled: boolean; train_years: number; test_years: number; grid: Record<string, number[]> | null };
}

export const IND_META: Record<Ind, { label: string; period?: number }> = {
  close: { label: "Close" },
  open: { label: "Open" },
  high: { label: "High" },
  low: { label: "Low" },
  volume: { label: "Volume" },
  sma: { label: "SMA", period: 50 },
  ema: { label: "EMA", period: 20 },
  rsi: { label: "RSI", period: 14 },
  atr: { label: "ATR", period: 14 },
  roc: { label: "ROC %", period: 63 },
  vol_sma: { label: "Avg volume", period: 20 },
  bb_upper: { label: "Bollinger upper", period: 20 },
  bb_lower: { label: "Bollinger lower", period: 20 },
  macd: { label: "MACD" },
  macd_signal: { label: "MACD signal" },
  highest: { label: "Highest high (prev)", period: 20 },
  lowest: { label: "Lowest low (prev)", period: 20 },
  // Events & news (M3). Days read 999 when no event is near; news is unknown before collection began.
  days_to_results: { label: "Days to results" },
  days_since_results: { label: "Days since results" },
  days_since_ex_div: { label: "Days since ex-dividend" },
  sentiment: { label: "News sentiment (avg)", period: 5 },
  news_count: { label: "News count", period: 3 },
};

export const OP_LABEL: Record<Op, string> = {
  ">": "is above",
  "<": "is below",
  ">=": "is at or above",
  "<=": "is at or below",
  crosses_above: "crosses above",
  crosses_below: "crosses below",
};

export const isValue = (o: Operand): o is { value: number } => "value" in o;

export function describeOperand(o: Operand): string {
  if (isValue(o)) return String(o.value);
  const m = IND_META[o.ind];
  const base = m.period !== undefined ? `${m.label}(${o.period ?? m.period})` : m.label;
  return o.mult && o.mult !== 1 ? `${o.mult} × ${base}` : base;
}

export function describeCondition(c: Condition): string {
  return `${describeOperand(c.left)} ${OP_LABEL[c.op]} ${describeOperand(c.right)}${c.for && c.for > 1 ? ` for ${c.for} days` : ""}`;
}

/** Numeric parameters in a definition, as walk-forward grid candidates: [path, label, current]. */
export function numericParams(d: StrategyDefinition): { path: string; label: string; value: number }[] {
  const out: { path: string; label: string; value: number }[] = [];
  const walkCond = (group: "entry" | "exit", key: "all" | "any", conds: Condition[]) =>
    conds.forEach((c, i) => {
      const where = `${group === "entry" ? "Entry" : "Exit"} ${i + 1}`;
      (["left", "right"] as const).forEach((side) => {
        const o = c[side];
        const p = `${group}.${key}.${i}.${side}`;
        if (isValue(o)) out.push({ path: `${p}.value`, label: `${where}: value (${describeCondition(c)})`, value: o.value });
        else {
          if (o.period !== undefined) out.push({ path: `${p}.period`, label: `${where}: ${IND_META[o.ind].label} period`, value: o.period });
          if (o.mult !== undefined) out.push({ path: `${p}.mult`, label: `${where}: ${IND_META[o.ind].label} multiplier`, value: o.mult });
        }
      });
    });
  walkCond("entry", "all", d.entry.all);
  if (d.exit) walkCond("exit", "any", d.exit.any);
  if (d.stop?.type === "atr") out.push({ path: "stop.mult", label: "Stop: ATR multiple", value: d.stop.mult });
  if (d.stop?.type === "pct") out.push({ path: "stop.value", label: "Stop: %", value: d.stop.value });
  if (d.target) out.push({ path: "target.value", label: `Target: ${d.target.type === "r" ? "R multiple" : "%"}`, value: d.target.value });
  if (d.time_stop) out.push({ path: "time_stop", label: "Time stop (sessions)", value: d.time_stop });
  return out;
}

export const DEFAULT_SETTINGS: RunSettings = {
  start: "2016-01-01",
  end: null,
  capital: 1_000_000,
  costs: { slippage_bps: 5, brokerage_pct: 0, brokerage_cap: 20 },
  walk_forward: { enabled: true, train_years: 3, test_years: 1, grid: null },
};

const c = (left: Operand, op: Op, right: Operand, forDays?: number): Condition =>
  forDays ? { left, op, right, for: forDays } : { left, op, right };

export const TEMPLATES: Record<string, StrategyDefinition> = {
  trend_pullback: {
    name: "Trend pullback",
    description: "Buy dips toward the 50-DMA inside a long-term uptrend when RSI turns back up; take profit when RSI gets overbought.",
    entry: { all: [
      c({ ind: "close" }, ">", { ind: "sma", period: 200 }),
      c({ ind: "close" }, "<", { ind: "sma", period: 50, mult: 1.03 }),
      c({ ind: "rsi", period: 14 }, "crosses_above", { value: 40 }),
    ] },
    exit: { any: [c({ ind: "rsi", period: 14 }, "crosses_above", { value: 70 })] },
    stop: { type: "atr", mult: 2, period: 14, trail: false },
    target: null,
    time_stop: 40,
    sizing: { risk_pct: 1, max_positions: 8, max_position_pct: 20 },
    rank: { by: { ind: "roc", period: 63 }, order: "desc" },
  },
  breakout: {
    name: "52-week breakout",
    description: "Buy closes above the prior 52-week high on above-average volume; trail a 3×ATR stop.",
    entry: { all: [
      c({ ind: "close" }, ">", { ind: "highest", period: 252 }),
      c({ ind: "volume" }, ">", { ind: "vol_sma", period: 20, mult: 1.5 }),
    ] },
    exit: null,
    stop: { type: "atr", mult: 3, period: 14, trail: true },
    target: null,
    time_stop: null,
    sizing: { risk_pct: 1, max_positions: 8, max_position_pct: 20 },
    rank: { by: { ind: "roc", period: 126 }, order: "desc" },
  },
  rsi_reversion: {
    name: "RSI mean reversion",
    description: "Buy short-term oversold readings in stocks above their 200-DMA; exit on the bounce.",
    entry: { all: [
      c({ ind: "close" }, ">", { ind: "sma", period: 200 }),
      c({ ind: "rsi", period: 2 }, "<", { value: 10 }),
    ] },
    exit: { any: [c({ ind: "close" }, ">", { ind: "sma", period: 5 })] },
    stop: { type: "pct", value: 8, trail: false },
    target: null,
    time_stop: 10,
    sizing: { risk_pct: 1, max_positions: 6, max_position_pct: 20 },
    rank: { by: { ind: "rsi", period: 2 }, order: "asc" },
  },
  golden_cross: {
    name: "Golden cross",
    description: "Buy when the 50-DMA crosses above the 200-DMA; exit on the reverse cross.",
    entry: { all: [c({ ind: "sma", period: 50 }, "crosses_above", { ind: "sma", period: 200 })] },
    exit: { any: [c({ ind: "sma", period: 50 }, "crosses_below", { ind: "sma", period: 200 })] },
    stop: { type: "pct", value: 15, trail: false },
    target: null,
    time_stop: null,
    sizing: { risk_pct: 2, max_positions: 10, max_position_pct: 15 },
    rank: { by: { ind: "roc", period: 63 }, order: "desc" },
  },
};

export const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
