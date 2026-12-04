import type { Run } from "./backtests";
import { supabase } from "./supabase";

/* ---------------------------------------------------------------- risk limits */

export interface RiskLimits {
  risk_per_trade_pct: number;
  max_position_pct: number;
  max_open_positions: number;
  max_sector_pct: number;
  max_gross_pct: number;
  daily_loss_pct: number;
  max_drawdown_pct: number;
  failure_dd_mult: number;
  failure_window: number;
  liquidity_pct: number;
  price_band_pct: number;
  circuit_pct: number;
}

/** Mirrors worker/veyrith_worker/risk/profile.py (defaults and allowed ranges). */
export const DEFAULT_LIMITS: RiskLimits = {
  risk_per_trade_pct: 1, max_position_pct: 20, max_open_positions: 8, max_sector_pct: 35, max_gross_pct: 100,
  daily_loss_pct: 2, max_drawdown_pct: 15, failure_dd_mult: 1.5, failure_window: 30, liquidity_pct: 1,
  price_band_pct: 10, circuit_pct: 20,
};

export const LIMIT_META: { key: keyof RiskLimits; label: string; unit: string; min: number; max: number; step: number; help: string }[] = [
  { key: "risk_per_trade_pct", label: "Risk per trade", unit: "% of equity", min: 0.05, max: 5, step: 0.05, help: "(entry − stop) × qty. Larger orders are resized." },
  { key: "max_position_pct", label: "Position size", unit: "% of equity", min: 1, max: 100, step: 1, help: "Per stock. Larger orders are resized." },
  { key: "max_open_positions", label: "Open positions", unit: "max", min: 1, max: 50, step: 1, help: "Per deployment. Extra entries are rejected." },
  { key: "max_sector_pct", label: "Sector concentration", unit: "% of equity", min: 5, max: 100, step: 1, help: "Per sector. Entries that would breach it are rejected." },
  { key: "max_gross_pct", label: "Gross exposure", unit: "% of equity", min: 5, max: 100, step: 1, help: "Cash account, no leverage. Below 100% entries are resized to fit." },
  { key: "daily_loss_pct", label: "Daily loss limit", unit: "% of equity", min: 0.1, max: 20, step: 0.1, help: "Realised + marked. Blocks new entries for the next session." },
  { key: "max_drawdown_pct", label: "Max drawdown", unit: "% from peak", min: 1, max: 60, step: 0.5, help: "Pauses the deployment and raises an alert." },
  { key: "failure_dd_mult", label: "Strategy failure: drawdown", unit: "× backtest max DD", min: 1, max: 5, step: 0.1, help: "Pauses if paper drawdown goes beyond this multiple of the backtest's worst." },
  { key: "failure_window", label: "Strategy failure: expectancy window", unit: "trades", min: 10, max: 200, step: 1, help: "Pauses if the mean R of the last N trades falls below the backtest's 5th percentile." },
  { key: "liquidity_pct", label: "Liquidity", unit: "% of 20-day traded value", min: 0.01, max: 20, step: 0.01, help: "Larger orders are resized." },
  { key: "price_band_pct", label: "Price band", unit: "± % of last close", min: 1, max: 30, step: 1, help: "Intended price must be inside it (matters for live limit orders)." },
  { key: "circuit_pct", label: "Bad-tick filter", unit: "± % signal-day move", min: 5, max: 40, step: 1, help: "Entries after a bigger one-day move are rejected as possible bad data." },
];

export interface RiskProfileRow {
  id: string;
  name: string;
  limits: Partial<RiskLimits>;
  created_at: string;
}

/* ---------------------------------------------------------------- rows */

export interface GateCheck {
  key: string;
  label: string;
  ok: boolean;
  value: string | number | null;
  required: string;
  detail?: string;
}

export interface Baseline {
  cagr_pct?: number | null;
  sharpe?: number | null;
  max_drawdown_pct?: number | null;
  win_rate_pct?: number | null;
  expectancy_r?: number | null;
  expectancy_floor_r?: number | null;
  expectancy_window?: number;
  trades?: number | null;
  trades_per_year?: number | null;
  avg_hold_days?: number | null;
  exposure_pct?: number | null;
  daily_mu?: number;
  daily_sigma?: number;
  cone_source?: string;
  wf_passed?: number | null;
  wf_windows?: number | null;
  warnings?: string[];
}

export type DeploymentStatus = "pending" | "rejected" | "active" | "paused" | "stopped";

export interface Deployment {
  id: string;
  name: string;
  strategy_name: string | null;
  status: DeploymentStatus;
  status_reason: string | null;
  capital: number;
  source_run_id: string;
  risk_profile_id: string | null;
  first_session: string | null;
  last_session: string | null;
  activated_at: string | null;
  created_at: string;
  gate: { passed: boolean; checks: GateCheck[]; evaluated_at: string } | null;
  baseline: Baseline | null;
  limits: RiskLimits | null;
  universe: string[] | null;
  equity: number | null;
  cash: number | null;
  invested: number | null;
  exposure_pct: number | null;
  drawdown_pct: number | null;
  day_pnl: number | null;
  day_pnl_pct: number | null;
  peak: number | null;
  open_positions: number | null;
  as_of: string | null;
  trades: number;
  alerts: number;
}

export interface Position {
  symbol: string;
  qty: number;
  avg_price: number;
  stop: number | null;
  target: number | null;
  opened_on: string;
  last_close: number | null;
  market_value: number | null;
  unrealised_pnl: number | null;
  risk_per_share: number | null;
  sector: string | null;
  pending_exit: string | null;
  as_of: string;
}

export interface Check {
  check: string;
  ok: boolean;
  action?: string | null;
  detail?: string;
  [k: string]: unknown;
}

export interface Order {
  id: number;
  session_date: string;
  symbol: string;
  side: "buy" | "sell";
  status: "proposed" | "approved" | "rejected" | "filled" | "cancelled";
  qty: number | null;
  max_qty: number | null;
  intended_price: number | null;
  reason: string | null;
  checks: Check[];
  inputs: Record<string, unknown>;
  fill_price: number | null;
  filled_qty: number | null;
  filled_session: string | null;
  note: string | null;
}

export interface PaperTrade {
  id: number;
  symbol: string;
  entry_date: string;
  exit_date: string;
  entry_price: number;
  exit_price: number;
  qty: number;
  pnl: number;
  pnl_pct: number;
  r: number | null;
  hold_days: number;
  reason: string;
  costs: number;
}

export interface DailyRow {
  session_date: string;
  equity: number;
  cash: number;
  invested: number;
  exposure_pct: number | null;
  peak: number | null;
  drawdown_pct: number | null;
  day_pnl: number | null;
  day_pnl_pct: number | null;
  open_positions: number | null;
}

export interface RiskEvent {
  id: number;
  deployment_id: string | null;
  session_date: string | null;
  kind: string;
  severity: "info" | "warn" | "alert";
  message: string;
  data: Record<string, unknown>;
  actor: string;
  created_at: string;
}

export interface SystemState {
  halted: boolean;
  reason: string | null;
  set_by: string | null;
  set_at: string;
}

export interface Summary {
  session_date: string;
  summary: string;
}

export interface DeploymentDetail {
  positions: Position[];
  orders: Order[];
  trades: PaperTrade[];
  daily: DailyRow[];
  events: RiskEvent[];
}

/* ---------------------------------------------------------------- queries */

function db() {
  if (!supabase) throw new Error("Paper trading needs Supabase (set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).");
  return supabase;
}

function check<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(friendly(r.error.message));
  return r.data as T;
}

/** Postgres errors from our functions are written for people; strip the noise from the rest. */
function friendly(msg: string): string {
  if (/relation .* does not exist|Could not find the (table|function)/i.test(msg)) {
    return "Paper trading tables aren't in the database yet. Apply the M4 migration: supabase db push";
  }
  return msg;
}

export async function listProfiles(): Promise<RiskProfileRow[]> {
  return check(await db().from("risk_profiles").select("id,name,limits,created_at").order("created_at"));
}

export async function saveProfile(name: string, limits: RiskLimits, id?: string): Promise<RiskProfileRow> {
  const row = { name: name.trim() || "Risk profile", limits };
  const q = id ? db().from("risk_profiles").update(row).eq("id", id) : db().from("risk_profiles").insert(row);
  return check(await q.select("id,name,limits,created_at").single());
}

export async function deleteProfile(id: string): Promise<void> {
  check(await db().from("risk_profiles").delete().eq("id", id));
}

export async function listDeployments(): Promise<Deployment[]> {
  return check(await db().from("deployment_overview").select("*").order("created_at", { ascending: false }));
}

export async function getDetail(id: string): Promise<DeploymentDetail> {
  const c = db();
  const [positions, orders, trades, daily, events] = await Promise.all([
    c.from("positions").select("*").eq("deployment_id", id).order("symbol"),
    c.from("orders").select("*").eq("deployment_id", id).order("id", { ascending: false }).limit(300),
    c.from("paper_trades").select("*").eq("deployment_id", id).order("exit_date", { ascending: false }).limit(500),
    c.from("portfolio_daily").select("*").eq("deployment_id", id).order("session_date"),
    c.from("risk_events").select("*").or(`deployment_id.eq.${id},deployment_id.is.null`).order("id", { ascending: false }).limit(100),
  ]);
  return {
    positions: check(positions), orders: check(orders), trades: check(trades),
    daily: check(daily), events: check(events),
  };
}

export async function recentEvents(limit = 40): Promise<RiskEvent[]> {
  return check(await db().from("risk_events").select("*").order("id", { ascending: false }).limit(limit));
}

export async function getSystemState(): Promise<SystemState | null> {
  return check(await db().from("system_state").select("halted,reason,set_by,set_at").maybeSingle());
}

export async function latestSummary(): Promise<Summary | null> {
  return check(await db().from("paper_summaries").select("session_date,summary").order("session_date", { ascending: false }).limit(1).maybeSingle());
}

export async function setKillSwitch(halted: boolean, reason: string): Promise<void> {
  check(await db().rpc("set_kill_switch", { p_halted: halted, p_reason: reason }));
}

export async function setDeploymentStatus(id: string, action: "pause" | "resume" | "stop", reason: string): Promise<string> {
  return check(await db().rpc("set_deployment_status", { p_id: id, p_action: action, p_reason: reason }));
}

export async function markCritiqueReviewed(runId: string, reviewed: boolean): Promise<string | null> {
  return check(await db().rpc("mark_critique_reviewed", { p_run_id: runId, p_reviewed: reviewed }));
}

export async function requestDeployment(runId: string, name: string, capital: number, profileId: string): Promise<Deployment> {
  return check(
    await db().from("deployments")
      .insert({ source_run_id: runId, name: name.trim(), capital, risk_profile_id: profileId })
      .select("*").single(),
  );
}

/* ---------------------------------------------------------------- promotion gate preview */

/** The gate checks the app can show before requesting (mirrors paper/gate.py static_checks).
 *  The worker re-checks everything and also runs the double-slippage stress test. */
export const GATE = { wfMinPassRate: 0.6, minTrades: 100, minOosTrades: 30 };

export function gatePreview(run: Run & { critique_reviewed_at?: string | null }, profile: RiskProfileRow | null): GateCheck[] {
  const r = run.results;
  const wf = r?.walk_forward;
  const windows = wf?.summary.windows ?? 0;
  const passed = wf?.summary.passed ?? 0;
  const trades = r?.metrics.trades ?? 0;
  const oos = (wf?.windows ?? []).reduce((n, w) => n + (w.test_trades ?? 0), 0);
  return [
    { key: "walk_forward", label: "Walk-forward pass rate", ok: windows > 0 && passed / windows >= GATE.wfMinPassRate,
      value: windows ? `${passed}/${windows}` : "not run", required: "≥ 60% of windows",
      detail: windows ? undefined : "Run the backtest with walk-forward validation on" },
    { key: "trades", label: "Trades in the full backtest", ok: trades >= GATE.minTrades, value: trades, required: `≥ ${GATE.minTrades}` },
    { key: "oos_trades", label: "Out-of-sample trades", ok: oos >= GATE.minOosTrades, value: oos, required: `≥ ${GATE.minOosTrades}` },
    { key: "critique", label: "Analyst critique reviewed", ok: !!run.critique_reviewed_at,
      value: run.critique_reviewed_at ? "reviewed" : "not yet", required: "marked reviewed by you" },
    { key: "risk_profile", label: "Risk profile chosen", ok: !!profile, value: profile?.name ?? "none", required: "a profile" },
    { key: "stress", label: "Profitable with double slippage", ok: true, value: "checked by the worker", required: "CAGR > 0" },
  ];
}

/* ---------------------------------------------------------------- derived numbers */

export function paperStats(trades: PaperTrade[]) {
  const rs = trades.map((t) => t.r).filter((x): x is number => x != null);
  const wins = trades.filter((t) => t.pnl > 0).length;
  return {
    trades: trades.length,
    winRate: trades.length ? (wins / trades.length) * 100 : null,
    expectancyR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
    netPnl: trades.reduce((a, t) => a + t.pnl, 0),
    avgHold: trades.length ? trades.reduce((a, t) => a + t.hold_days, 0) / trades.length : null,
  };
}

/** Expected equity range after h sessions, from the baseline's daily log-return mean and volatility (5–95%). */
export function cone(capital: number, b: Baseline | null, h: number): { lo: number; mid: number; hi: number } {
  const mu = b?.daily_mu ?? 0, sd = b?.daily_sigma ?? 0;
  const z = 1.645;
  return {
    lo: capital * Math.exp(mu * h - z * sd * Math.sqrt(h)),
    mid: capital * Math.exp(mu * h),
    hi: capital * Math.exp(mu * h + z * sd * Math.sqrt(h)),
  };
}
