// Read-only paper-trading tools (M4), shared by the deployed function and analyst-local/.
// Queries go to Supabase's REST API *as the signed-in user*, so row-level security limits every
// result to that user's own deployments. Plain fetch, so it runs in Deno and Node alike.

export interface Rest {
  get(path: string): Promise<any[]>;
}

export function restClient(url: string, apiKey: string, userToken: string): Rest {
  const base = url.replace(/\/$/, "") + "/rest/v1/";
  return {
    async get(path: string) {
      const res = await fetch(base + path, { headers: { apikey: apiKey, Authorization: `Bearer ${userToken}` } });
      if (!res.ok) throw new Error(`Database error ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    },
  };
}

export const PORTFOLIO_TOOL_NAMES = ["get_portfolio", "get_orders", "get_risk_events"];

const DEPLOYMENT_DESC = "Optional: a deployment's name (or part of it) or id. Omit for all of the user's deployments.";

export const PORTFOLIO_TOOLS = [
  {
    name: "get_portfolio",
    description:
      "The user's paper-trading portfolio (no real money): kill switch state; each deployment's status (active/paused/stopped/pending/rejected with reason), capital, latest equity, day P&L, drawdown from peak, exposure, frozen risk limits; open positions with stop/target; paper-trade statistics (trades, win rate, expectancy in R) next to the backtest baseline they were promoted on; and the latest daily summary. Use it for any question about deployments, positions or paper performance.",
    input_schema: { type: "object", properties: { deployment: { type: "string", description: DEPLOYMENT_DESC } } },
  },
  {
    name: "get_orders",
    description:
      "Paper orders with the risk engine's decision for each: approved / rejected / filled / cancelled, the reason, the size cap if it was resized, the failed check, and fill price. Newest first.",
    input_schema: {
      type: "object",
      properties: {
        deployment: { type: "string", description: DEPLOYMENT_DESC },
        days: { type: "integer", description: "Decision sessions within this many days, 1–90. Default 10." },
        status: { type: "string", enum: ["approved", "rejected", "filled", "cancelled"] },
      },
    },
  },
  {
    name: "get_risk_events",
    description:
      "The append-only risk log: daily-loss blocks, drawdown kill switch, strategy-failure pauses, rejected orders, manual pauses/resumes/stops, kill switch on/off, data problems. Newest first.",
    input_schema: {
      type: "object",
      properties: {
        deployment: { type: "string", description: DEPLOYMENT_DESC },
        days: { type: "integer", description: "1–180, default 30" },
        severity: { type: "string", enum: ["info", "warn", "alert"], description: "Optional minimum: warn includes alert" },
      },
    },
  },
];

type Input = Record<string, unknown>;

function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : dflt;
  return Math.min(hi, Math.max(lo, n));
}

const r2 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 100) / 100);
const isoDaysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

async function resolve(rest: Rest, input: Input): Promise<any[]> {
  const rows = await rest.get("deployment_overview?select=*&order=created_at.desc");
  const q = typeof input.deployment === "string" ? input.deployment.trim().toLowerCase() : "";
  if (!q) return rows;
  const hit = rows.filter((r) => r.id.startsWith(q) || String(r.name).toLowerCase().includes(q));
  if (!hit.length) throw new Error(`No deployment matches "${input.deployment}". Deployments: ${rows.map((r) => r.name).join(", ") || "none"}`);
  return hit;
}

const inList = (ids: string[]) => `in.(${ids.join(",")})`;

function stats(trades: any[]) {
  if (!trades.length) return { trades: 0 };
  const rs = trades.map((t) => t.r).filter((x) => x != null);
  const wins = trades.filter((t) => t.pnl > 0).length;
  return {
    trades: trades.length,
    win_rate_pct: r2((wins / trades.length) * 100),
    expectancy_r: rs.length ? r2(rs.reduce((a: number, b: number) => a + b, 0) / rs.length) : null,
    net_pnl: r2(trades.reduce((a: number, t: any) => a + t.pnl, 0)),
    avg_hold_days: r2(trades.reduce((a: number, t: any) => a + t.hold_days, 0) / trades.length),
  };
}

export async function runPortfolioTool(rest: Rest, name: string, input: Input): Promise<unknown> {
  switch (name) {
    case "get_portfolio": {
      const deps = await resolve(rest, input);
      const [halt] = await rest.get("system_state?select=halted,reason,set_at");
      const ids = deps.map((d) => d.id);
      const [positions, trades, summary] = ids.length
        ? await Promise.all([
            rest.get(`positions?select=*&deployment_id=${inList(ids)}`),
            rest.get(`paper_trades?select=deployment_id,symbol,entry_date,exit_date,pnl,pnl_pct,r,hold_days,reason&deployment_id=${inList(ids)}&order=exit_date.desc`),
            rest.get("paper_summaries?select=session_date,summary&order=session_date.desc&limit=1"),
          ])
        : [[], [], []];
      return {
        note: "Paper trading only: simulated fills at the next open with modelled slippage; no real orders.",
        kill_switch: halt ? { on: halt.halted, reason: halt.reason, since: halt.set_at } : { on: false },
        latest_summary: summary[0] ?? null,
        deployments: deps.map((d) => {
          const mine = trades.filter((t: any) => t.deployment_id === d.id);
          const b = d.baseline ?? {};
          return {
            id: d.id, name: d.name, strategy: d.strategy_name, status: d.status, status_reason: d.status_reason,
            capital: d.capital, as_of: d.as_of, equity: r2(d.equity), day_pnl: r2(d.day_pnl), day_pnl_pct: r2(d.day_pnl_pct),
            drawdown_pct: r2(d.drawdown_pct), exposure_pct: r2(d.exposure_pct), first_session: d.first_session,
            last_session: d.last_session, risk_limits: d.limits, alerts: d.alerts,
            paper: stats(mine),
            backtest_baseline: {
              cagr_pct: b.cagr_pct, sharpe: b.sharpe, max_drawdown_pct: b.max_drawdown_pct, win_rate_pct: b.win_rate_pct,
              expectancy_r: b.expectancy_r, expectancy_floor_r: b.expectancy_floor_r, trades_per_year: b.trades_per_year,
              walk_forward: b.wf_windows ? `${b.wf_passed}/${b.wf_windows}` : null,
            },
            recent_trades: mine.slice(0, 10),
            positions: positions.filter((p: any) => p.deployment_id === d.id).map((p: any) => ({
              symbol: p.symbol, qty: p.qty, avg_price: r2(p.avg_price), last_close: r2(p.last_close), stop: r2(p.stop),
              target: r2(p.target), opened_on: p.opened_on, unrealised_pnl: r2(p.unrealised_pnl), sector: p.sector,
              exit_pending: p.pending_exit,
            })),
          };
        }),
      };
    }

    case "get_orders": {
      const deps = await resolve(rest, input);
      if (!deps.length) return { orders: [] };
      const days = clampInt(input.days, 1, 90, 10);
      let path = `orders?select=deployment_id,session_date,symbol,side,status,qty,max_qty,intended_price,reason,checks,fill_price,filled_qty,filled_session,note` +
        `&deployment_id=${inList(deps.map((d) => d.id))}&session_date=gte.${isoDaysAgo(days)}&order=id.desc&limit=150`;
      if (typeof input.status === "string" && /^[a-z]{3,12}$/.test(input.status)) path += `&status=eq.${input.status}`;
      const names = new Map(deps.map((d) => [d.id, d.name]));
      const rows = await rest.get(path);
      return {
        window_days: days,
        orders: rows.map((o: any) => ({
          deployment: names.get(o.deployment_id), decided_on: o.session_date, symbol: o.symbol, side: o.side, status: o.status,
          qty: o.qty, size_cap: o.max_qty, intended_price: r2(o.intended_price), reason: o.reason,
          failed_check: (o.checks ?? []).filter((c: any) => c.ok === false).map((c: any) => c.check).pop() ?? null,
          fill_price: r2(o.fill_price), filled_qty: o.filled_qty, filled_on: o.filled_session, fill_note: o.note,
        })),
      };
    }

    case "get_risk_events": {
      const days = clampInt(input.days, 1, 180, 30);
      let path = `risk_events?select=deployment_id,session_date,kind,severity,message,actor,created_at&created_at=gte.${isoDaysAgo(days)}&order=id.desc&limit=100`;
      let names = new Map<string, string>();
      if (typeof input.deployment === "string" && input.deployment.trim()) {
        const deps = await resolve(rest, input);
        names = new Map(deps.map((d) => [d.id, d.name]));
        path += `&or=(deployment_id.${inList(deps.map((d) => d.id))},deployment_id.is.null)`;
      } else {
        names = new Map((await resolve(rest, {})).map((d) => [d.id, d.name]));
      }
      if (input.severity === "warn") path += "&severity=in.(warn,alert)";
      if (input.severity === "alert") path += "&severity=eq.alert";
      const rows = await rest.get(path);
      return {
        window_days: days,
        events: rows.map((e: any) => ({ ...e, deployment: e.deployment_id ? names.get(e.deployment_id) ?? e.deployment_id : "all deployments", deployment_id: undefined })),
      };
    }

    default:
      throw new Error(`Unknown tool ${name}`);
  }
}
