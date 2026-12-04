// Local versions of the Analyst's read-only tools. Same names and behaviour as
// supabase/functions/analyst/tools.ts, but reading the JSON the worker writes to web/public/demo.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { PORTFOLIO_TOOLS, PORTFOLIO_TOOL_NAMES, runPortfolioTool, type Rest } from "../supabase/functions/analyst/portfolio.ts";

const DEMO_DIR = join(import.meta.dirname, "..", "web", "public", "demo");
const SYMBOL_RE = /^[A-Z0-9&-]{1,20}$/;
const TRENDS = ["Uptrend", "Downtrend", "Mixed"] as const;
const MOMENTUM = ["Overbought", "Firm", "Neutral", "Weak", "Oversold"] as const;
const SORTABLE = ["change_pct", "market_cap", "pe", "roe", "ret_1m", "ret_3m", "ret_1y", "rsi14", "dist_sma200_pct"] as const;

type Row = Record<string, any>;

async function readJson(file: string): Promise<any> {
  try {
    return JSON.parse(await readFile(join(DEMO_DIR, file), "utf8"));
  } catch {
    throw new Error(`Missing ${file}. Run the worker first: python -m veyrith_worker.ingest --target demo`);
  }
}

function sym(v: string): string {
  const s = v.trim().toUpperCase();
  if (!SYMBOL_RE.test(s)) throw new Error(`Invalid symbol: ${v}`);
  return s;
}

async function overview(): Promise<Row[]> {
  return readJson("overview.json");
}

async function stockDoc(symbol: string): Promise<Row> {
  const rows = await overview();
  if (!rows.some((r) => r.symbol === symbol)) throw new Error(`${symbol} is not in the covered universe (currently Nifty 50).`);
  return readJson(join("stocks", `${symbol.replace(/&/g, "_")}.json`));
}

function compactRow(r: Row) {
  const st = r.stats ?? {};
  return {
    symbol: r.symbol, name: r.name, sector: r.sector, as_of: r.as_of,
    close: r.last_close, change_pct: r.change_pct,
    trend: r.trend, momentum: r.momentum, volatility: r.volatility, volume: r.volume_state,
    support: r.support, resistance: r.resistance,
    rsi14: st.rsi14, ret_1m: st.ret_1m, ret_3m: st.ret_3m, ret_1y: st.ret_1y,
    dist_sma200_pct: st.dist_sma200_pct,
    market_cap: r.market_cap, pe: r.pe, roe: r.roe,
    patterns: (r.patterns ?? []).map((p: { key: string }) => p.key),
  };
}

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: String((e as Error).message ?? e) }], isError: true });

const r2 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 100) / 100);

export const TOOL_NAMES = ["get_stock_snapshot", "get_price_history", "screen_stocks", "compare_stocks", "get_news", "get_events", "search_news", ...PORTFOLIO_TOOL_NAMES];

const NEWS_DIR = join(DEMO_DIR, "news");

async function newsDoc(symbol: string): Promise<{ items: Row[]; events: Row[] }> {
  try {
    return JSON.parse(await readFile(join(NEWS_DIR, `${symbol.replace(/&/g, "_")}.json`), "utf8"));
  } catch {
    throw new Error("No news collected yet. Run: python -m veyrith_worker.news");
  }
}

const newsRow = (r: Row) => ({
  title: r.title, source: r.source, url: r.url, published_at: r.published_at, session_date: r.session_date,
  category: r.category, sentiment: r.sentiment_label ?? null, score: r.sentiment_score ?? null,
});

const confidentFor = (r: Row, symbol: string) =>
  (r.symbols ?? []).some((m: Row) => m.symbol === symbol && m.confidence >= 0.8);

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

export const localTools = [
  tool(
    "get_stock_snapshot",
    "Latest computed read for one NSE stock: last close and change, trend/momentum/volatility/volume states with details, support and resistance, detected patterns, returns (1W–1Y), moving averages, RSI, ATR%, 52-week range, and fundamentals (market cap in INR, P/E, P/B, ROE, debt/equity, growth, dividend yield, beta). Ratios like ROE and growth are fractions (0.12 = 12%). Use this first for any question about a specific stock.",
    { symbol: z.string().describe("NSE symbol, e.g. RELIANCE, HDFCBANK, M&M") },
    async ({ symbol }) => {
      try {
        const doc = await stockDoc(sym(symbol));
        return ok({ ...doc.instrument, ...doc.snapshot, ...(doc.fundamentals ?? {}) });
      } catch (e) {
        return fail(e);
      }
    },
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "get_price_history",
    "Daily OHLCV with indicators (SMA 20/50/200, RSI 14, MACD + signal, ATR 14, Bollinger bands, 20-day average volume) for one stock, most recent last. Returns columns + rows to keep it compact. Use for questions about how price behaved over a period, swing points, or reactions to levels.",
    {
      symbol: z.string().describe("NSE symbol"),
      days: z.number().int().optional().describe("Number of most recent sessions, 5–250. Default 60."),
    },
    async ({ symbol, days }) => {
      try {
        const s = sym(symbol);
        const n = Math.min(250, Math.max(5, Math.round(days ?? 60)));
        const se = (await stockDoc(s)).series;
        const keys = ["open", "high", "low", "close", "volume", "sma20", "sma50", "sma200", "rsi14", "macd", "macd_signal", "atr14", "bb_upper", "bb_lower", "vol_sma20"];
        const start = Math.max(0, se.date.length - n);
        const rows = se.date.slice(start).map((d: string, k: number) => {
          const i = start + k;
          return [d, ...keys.map((key) => (key === "volume" || key === "vol_sma20" ? (se[key][i] == null ? null : Math.round(se[key][i])) : r2(se[key][i])))];
        });
        return ok({ symbol: s, columns: ["date", ...keys], rows });
      } catch (e) {
        return fail(e);
      }
    },
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "screen_stocks",
    "Filter the covered universe (currently Nifty 50) by computed state and fundamentals. All filters are optional and combined with AND. Returns a compact row per match.",
    {
      trend: z.enum(TRENDS).optional(),
      momentum: z.enum(MOMENTUM).optional(),
      sector: z.string().optional().describe("Exact sector name as shown in snapshots, e.g. 'Financial Services'"),
      pattern: z.string().optional().describe("Pattern key, e.g. higher_lows, lower_highs, inside_bar, bullish_engulfing, bearish_engulfing, sma50_streak, golden_cross, death_cross, near_52w_high, near_52w_low, volume_spike, bb_squeeze"),
      max_pe: z.number().optional(),
      min_roe: z.number().optional().describe("Fraction, 0.15 = 15%"),
      sort_by: z.enum(SORTABLE).optional(),
      descending: z.boolean().optional().describe("Default true"),
      limit: z.number().int().optional().describe("1–50, default 15"),
    },
    async (f) => {
      try {
        let rows = (await overview()).filter((r) =>
          (!f.trend || r.trend === f.trend) &&
          (!f.momentum || r.momentum === f.momentum) &&
          (!f.sector || r.sector === f.sector) &&
          (f.max_pe == null || (r.pe != null && r.pe > 0 && r.pe <= f.max_pe)) &&
          (f.min_roe == null || (r.roe != null && r.roe >= f.min_roe)),
        ).map(compactRow);
        if (f.pattern) rows = rows.filter((r) => r.patterns.includes(f.pattern!));
        const by = f.sort_by ?? "change_pct";
        const desc = f.descending !== false;
        rows.sort((a: Row, b: Row) => ((a[by] ?? -Infinity) - (b[by] ?? -Infinity)) * (desc ? -1 : 1));
        const limit = Math.min(50, Math.max(1, Math.round(f.limit ?? 15)));
        return ok({ matched: rows.length, rows: rows.slice(0, limit) });
      } catch (e) {
        return fail(e);
      }
    },
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "compare_stocks",
    "Side-by-side computed snapshot rows (states, returns, levels, fundamentals) for 2–6 stocks.",
    { symbols: z.array(z.string()).describe("2–6 NSE symbols") },
    async ({ symbols }) => {
      try {
        const list = [...new Set(symbols.map(sym))];
        if (list.length < 2 || list.length > 6) throw new Error("Provide 2–6 symbols.");
        const rows = (await overview()).filter((r) => list.includes(r.symbol)).map(compactRow);
        return ok({ rows, missing: list.filter((s) => !rows.some((r) => r.symbol === s)) });
      } catch (e) {
        return fail(e);
      }
    },
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "get_news",
    "Recent news headlines for one stock, newest first: title, source, link, publish time (UTC), the trading session it belongs to (after 15:30 IST counts toward the next session), category (results, dividend, rating, order, deal, fundraise, management, regulatory, pledge, other) and sentiment where the model is confident. Headlines only, from publisher feeds and news search — not exchange filings. Also returns the stock's results/dividend dates and 3-day news counts.",
    {
      symbol: z.string().describe("NSE symbol"),
      days: z.number().int().optional().describe("Look back this many days, 1–30. Default 7."),
      category: z.string().optional().describe("Optional category filter"),
      limit: z.number().int().optional().describe("1–40, default 20"),
    },
    async ({ symbol, days, category, limit }) => {
      try {
        const s = sym(symbol);
        const since = daysAgo(Math.min(30, Math.max(1, Math.round(days ?? 7))));
        const doc = await newsDoc(s);
        const items = doc.items
          .filter((r) => confidentFor(r, s) && r.published_at >= since && (!category || r.category === category))
          .slice(0, Math.min(40, Math.max(1, Math.round(limit ?? 20))))
          .map(newsRow);
        const summary = (JSON.parse(await readFile(join(NEWS_DIR, "summary.json"), "utf8")) as Row[]).find((r) => r.symbol === s) ?? null;
        return ok({ symbol: s, summary, items });
      } catch (e) {
        return fail(e);
      }
    },
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "get_events",
    "Quarterly results dates and ex-dividend dates. With a symbol: that stock's recent and upcoming events. Without: all events in the next N days across the covered universe (e.g. 'results this week'). 'date' is the IST announcement day; 'session_date' is the first trading session that can react to it.",
    {
      symbol: z.string().optional().describe("Optional NSE symbol"),
      upcoming_days: z.number().int().optional().describe("Without a symbol: window ahead, 1–60. Default 14."),
    },
    async ({ symbol, upcoming_days }) => {
      try {
        const today = new Date().toISOString().slice(0, 10);
        if (symbol) {
          const s = sym(symbol);
          const since = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
          const events = (await newsDoc(s)).events.filter((e) => e.date >= since)
            .map((e) => ({ type: e.type, date: e.date, session_date: e.session_date, detail: e.detail }));
          return ok({ symbol: s, events });
        }
        const until = new Date(Date.now() + Math.min(60, Math.max(1, Math.round(upcoming_days ?? 14))) * 86_400_000).toISOString().slice(0, 10);
        const out: Row[] = [];
        for (const r of await overview()) {
          for (const e of (await newsDoc(r.symbol).catch(() => ({ events: [] as Row[], items: [] }))).events) {
            if (e.date >= today && e.date <= until) out.push({ symbol: r.symbol, type: e.type, date: e.date, session_date: e.session_date, detail: e.detail });
          }
        }
        out.sort((a, b) => a.date.localeCompare(b.date));
        return ok({ window: [today, until], events: out });
      } catch (e) {
        return fail(e);
      }
    },
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "search_news",
    "Search recent headlines across the covered universe by keyword (e.g. 'SEBI', 'order win', 'crude'). Returns matching headlines with their tagged stocks.",
    {
      query: z.string().describe("Keyword or phrase, 2–60 characters"),
      days: z.number().int().optional().describe("1–30, default 7"),
    },
    async ({ query, days }) => {
      try {
        const q = query.trim().toLowerCase();
        if (q.length < 2 || q.length > 60) throw new Error("query must be 2–60 characters");
        const since = daysAgo(Math.min(30, Math.max(1, Math.round(days ?? 7))));
        const seen = new Map<string, Row>();
        for (const r of await overview()) {
          for (const it of (await newsDoc(r.symbol).catch(() => ({ items: [] as Row[], events: [] }))).items) {
            if (it.published_at < since || !it.title.toLowerCase().includes(q)) continue;
            const syms = (it.symbols ?? []).filter((m: Row) => m.confidence >= 0.8).map((m: Row) => m.symbol);
            if (syms.length) seen.set(it.id, { ...newsRow(it), symbols: syms });
          }
        }
        const items = [...seen.values()].sort((a, b) => b.published_at.localeCompare(a.published_at)).slice(0, 30);
        return ok({ query: q, items });
      } catch (e) {
        return fail(e);
      }
    },
    { annotations: { readOnlyHint: true } },
  ),
];

// Paper-trading tools (M4). Same logic as the deployed function (supabase/functions/analyst/portfolio.ts),
// querying Supabase as the signed-in user; `rest` is null when the app runs without Supabase or signed out.
const describe = (name: string) => PORTFOLIO_TOOLS.find((t) => t.name === name)!.description;
const deploymentArg = z.string().optional().describe("Optional: a deployment's name (or part of it) or id. Omit for all.");

export function portfolioTools(rest: Rest | null) {
  const run = async (name: string, input: Record<string, unknown>) => {
    try {
      if (!rest) throw new Error("Paper trading needs Supabase and a signed-in user (it isn't available in local-data mode).");
      return ok(await runPortfolioTool(rest, name, input));
    } catch (e) {
      return fail(e);
    }
  };
  return [
    tool("get_portfolio", describe("get_portfolio"), { deployment: deploymentArg }, (i) => run("get_portfolio", i),
      { annotations: { readOnlyHint: true } }),
    tool("get_orders", describe("get_orders"), {
      deployment: deploymentArg,
      days: z.number().int().optional().describe("Decision sessions within this many days, 1–90. Default 10."),
      status: z.enum(["approved", "rejected", "filled", "cancelled"]).optional(),
    }, (i) => run("get_orders", i), { annotations: { readOnlyHint: true } }),
    tool("get_risk_events", describe("get_risk_events"), {
      deployment: deploymentArg,
      days: z.number().int().optional().describe("1–180, default 30"),
      severity: z.enum(["info", "warn", "alert"]).optional().describe("Optional minimum: warn includes alert"),
    }, (i) => run("get_risk_events", i), { annotations: { readOnlyHint: true } }),
  ];
}
