import { supabase } from "./supabase";
import type { RunSettings, StrategyDefinition } from "./strategy";

export interface SavedStrategy {
  id: string;
  name: string;
  description: string | null;
  definition: StrategyDefinition;
  updated_at: string;
}

export interface Trade {
  symbol: string;
  entry_date: string;
  exit_date: string;
  entry_price: number;
  exit_price: number;
  qty: number;
  pnl: number;
  pnl_pct: number;
  r: number | null;
  hold: number;
  reason: "rule" | "stop" | "target" | "time" | "end";
  costs: number;
}

export interface WFWindow {
  train: [string, string];
  test: [string, string];
  params: Record<string, number>;
  train_sharpe: number | null;
  train_trades: number;
  test_return_pct: number | null;
  test_sharpe: number | null;
  test_max_dd_pct: number | null;
  test_trades: number;
  benchmark_return_pct: number | null;
  passed: boolean;
  note: string | null;
}

export interface Metrics {
  total_return_pct?: number | null;
  cagr_pct?: number | null;
  volatility_pct?: number | null;
  sharpe?: number | null;
  sortino?: number | null;
  max_drawdown_pct?: number | null;
  longest_drawdown_days?: number;
  calmar?: number | null;
  trades?: number;
  win_rate_pct?: number | null;
  avg_win_pct?: number | null;
  avg_loss_pct?: number | null;
  avg_win_r?: number | null;
  avg_loss_r?: number | null;
  expectancy_r?: number | null;
  profit_factor?: number | null;
  avg_hold_days?: number | null;
  exit_reasons?: Record<string, number>;
  exposure_pct?: number;
  gross_cagr_pct?: number | null;
  cost_drag_pct?: number | null;
  total_costs?: number;
  slippage_est?: number;
}

export interface Results {
  engine_version: string;
  period: { start: string; end: string };
  universe: string[];
  metrics: Metrics;
  benchmark_metrics: Metrics;
  equity: { dates: string[]; equity: number[]; benchmark: number[]; drawdown: number[] };
  yearly: { year: number; strategy_pct: number | null; benchmark_pct: number | null; partial: boolean }[];
  costs: Record<string, number>;
  trades: Trade[];
  trades_truncated: boolean;
  walk_forward: {
    train_years: number;
    test_years: number;
    grid: Record<string, number[]>;
    combinations: number;
    windows: WFWindow[];
    summary: { windows: number; passed: number; oos_cagr_pct?: number | null; oos_sharpe?: number | null; oos_max_drawdown_pct?: number | null; param_changes?: number };
    oos: { dates: string[]; equity: number[] } | null;
  } | null;
  warnings: string[];
  runtime_s: number;
}

export interface Run {
  id: string;
  strategy_id: string | null;
  strategy_name: string;
  definition: StrategyDefinition;
  settings: RunSettings;
  status: "queued" | "running" | "done" | "failed";
  error: string | null;
  results: Results | null;
  created_at: string;
  finished_at: string | null;
  critique_reviewed_at?: string | null;
}

export type RunSummary = Pick<Run, "id" | "strategy_id" | "strategy_name" | "status" | "error" | "created_at" | "finished_at"> & {
  cagr: number | null;
  sharpe: number | null;
};

function db() {
  if (!supabase) throw new Error("Strategy Lab needs Supabase (set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).");
  return supabase;
}

function check<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

export async function listStrategies(): Promise<SavedStrategy[]> {
  return check(await db().from("strategies").select("id,name,description,definition,updated_at").order("updated_at", { ascending: false }));
}

export async function saveStrategy(def: StrategyDefinition, id?: string | null): Promise<SavedStrategy> {
  const row = { name: def.name.trim() || "Untitled strategy", description: def.description ?? null, definition: def };
  const q = id
    ? db().from("strategies").update(row).eq("id", id)
    : db().from("strategies").insert(row);
  return check(await q.select("id,name,description,definition,updated_at").single());
}

export async function deleteStrategy(id: string): Promise<void> {
  check(await db().from("strategies").delete().eq("id", id));
}

export async function listRuns(limit = 30): Promise<RunSummary[]> {
  const rows = check(
    await db()
      .from("backtest_runs")
      .select("id,strategy_id,strategy_name,status,error,created_at,finished_at,cagr:results->metrics->cagr_pct,sharpe:results->metrics->sharpe")
      .order("created_at", { ascending: false })
      .limit(limit),
  );
  return rows as unknown as RunSummary[];
}

export async function getRun(id: string): Promise<Run> {
  return check(await db().from("backtest_runs").select("*").eq("id", id).single());
}

export async function enqueueRun(def: StrategyDefinition, settings: RunSettings, strategyId: string | null): Promise<Run> {
  return check(
    await db()
      .from("backtest_runs")
      .insert({ strategy_id: strategyId, strategy_name: def.name || "Untitled strategy", definition: def, settings })
      .select("*")
      .single(),
  );
}

export async function deleteRun(id: string): Promise<void> {
  check(await db().from("backtest_runs").delete().eq("id", id));
}

/** Compact summary of a finished run, for the Analyst's critique context. */
export function runContext(run: Run): string {
  const r = run.results!;
  const ctx = {
    strategy: run.definition,
    settings: run.settings,
    period: r.period,
    universe: `${r.universe.length} stocks (current Nifty 50)`,
    metrics: r.metrics,
    benchmark_nifty50: r.benchmark_metrics,
    yearly: r.yearly,
    walk_forward: r.walk_forward && {
      setup: `${r.walk_forward.train_years}y train / ${r.walk_forward.test_years}y test, ${r.walk_forward.combinations} parameter combinations`,
      grid: r.walk_forward.grid,
      summary: r.walk_forward.summary,
      windows: r.walk_forward.windows.map((w) => ({ test: w.test, params: w.params, ret: w.test_return_pct, sharpe: w.test_sharpe, nifty: w.benchmark_return_pct, trades: w.test_trades, passed: w.passed })),
    },
    costs: r.costs,
    known_limitations: r.warnings,
  };
  return JSON.stringify(ctx);
}
