// Read-only tools the Analyst can call. Each returns computed data from Postgres;
// the model never calculates indicators itself.

import type Anthropic from "npm:@anthropic-ai/sdk@1.16.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";

const SYMBOL_RE = /^[A-Z0-9&-]{1,20}$/;
const TRENDS = ["Uptrend", "Downtrend", "Mixed"];
const MOMENTUM = ["Overbought", "Firm", "Neutral", "Weak", "Oversold"];
const SORTABLE = ["change_pct", "market_cap", "pe", "roe", "ret_1m", "ret_3m", "ret_1y", "rsi14", "dist_sma200_pct"];

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "get_stock_snapshot",
    description:
      "Latest computed read for one NSE stock: last close and change, trend/momentum/volatility/volume states with details, support and resistance, detected patterns, returns (1W–1Y), moving averages, RSI, ATR%, 52-week range, and fundamentals (market cap in INR, P/E, P/B, ROE, debt/equity, growth, dividend yield, beta). Ratios like ROE and growth are fractions (0.12 = 12%). Use this first for any question about a specific stock.",
    input_schema: {
      type: "object",
      properties: { symbol: { type: "string", description: "NSE symbol, e.g. RELIANCE, HDFCBANK, M&M" } },
      required: ["symbol"],
    },
  },
  {
    name: "get_price_history",
    description:
      "Daily OHLCV with indicators (SMA 20/50/200, RSI 14, MACD + signal, ATR 14, Bollinger bands, 20-day average volume) for one stock, most recent last. Returns columns + rows to keep it compact. Use for questions about how price behaved over a period, swing points, or reactions to levels.",
    input_schema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "NSE symbol" },
        days: { type: "integer", description: "Number of most recent sessions, 5–250. Default 60." },
      },
      required: ["symbol"],
    },
  },
  {
    name: "screen_stocks",
    description:
      "Filter the covered universe (currently Nifty 50) by computed state and fundamentals. All filters are optional and combined with AND. Returns a compact row per match.",
    input_schema: {
      type: "object",
      properties: {
        trend: { type: "string", enum: TRENDS },
        momentum: { type: "string", enum: MOMENTUM },
        sector: { type: "string", description: "Exact sector name as shown in snapshots, e.g. 'Financial Services'" },
        pattern: { type: "string", description: "Pattern key, e.g. higher_lows, lower_highs, inside_bar, bullish_engulfing, bearish_engulfing, sma50_streak, golden_cross, death_cross, near_52w_high, near_52w_low, volume_spike, bb_squeeze" },
        max_pe: { type: "number" },
        min_roe: { type: "number", description: "Fraction, 0.15 = 15%" },
        sort_by: { type: "string", enum: SORTABLE },
        descending: { type: "boolean", description: "Default true" },
        limit: { type: "integer", description: "1–50, default 15" },
      },
    },
  },
  {
    name: "compare_stocks",
    description: "Side-by-side computed snapshot rows (states, returns, levels, fundamentals) for 2–6 stocks.",
    input_schema: {
      type: "object",
      properties: { symbols: { type: "array", items: { type: "string" }, description: "2–6 NSE symbols" } },
      required: ["symbols"],
    },
  },
  {
    name: "get_news",
    description:
      "Recent news headlines for one stock, newest first: title, source, link, publish time (UTC), the trading session it belongs to (after 15:30 IST counts toward the next session), category (results, dividend, rating, order, deal, fundraise, management, regulatory, pledge, other) and sentiment where the model is confident. Headlines only, from publisher feeds and news search — not exchange filings. Also returns the stock's results/dividend dates and 3-day news counts.",
    input_schema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "NSE symbol" },
        days: { type: "integer", description: "Look back this many days, 1–30. Default 7." },
        category: { type: "string", description: "Optional category filter" },
        limit: { type: "integer", description: "1–40, default 20" },
      },
      required: ["symbol"],
    },
  },
  {
    name: "get_events",
    description:
      "Quarterly results dates and ex-dividend dates. With a symbol: that stock's recent and upcoming events. Without: all events in the next N days across the covered universe (e.g. 'results this week'). 'date' is the IST announcement day; 'session_date' is the first trading session that can react to it.",
    input_schema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Optional NSE symbol" },
        upcoming_days: { type: "integer", description: "Without a symbol: window ahead, 1–60. Default 14." },
      },
    },
  },
  {
    name: "search_news",
    description: "Search recent headlines across the covered universe by keyword (e.g. 'SEBI', 'order win', 'crude'). Returns matching headlines with their tagged stocks.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword or phrase, 2–60 characters" },
        days: { type: "integer", description: "1–30, default 7" },
      },
      required: ["query"],
    },
  },
];

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function newsRow(r: Record<string, any>) {
  return {
    title: r.title, source: r.source, url: r.url, published_at: r.published_at, session_date: r.session_date,
    category: r.category, sentiment: r.sentiment_label ?? null, score: r.sentiment_score ?? null,
  };
}

type Input = Record<string, unknown>;

function sym(v: unknown): string {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  if (!SYMBOL_RE.test(s)) throw new Error(`Invalid symbol: ${JSON.stringify(v)}`);
  return s;
}

function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : dflt;
  return Math.min(hi, Math.max(lo, n));
}

function compactRow(r: Record<string, any>) {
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

export async function runTool(db: SupabaseClient, name: string, raw: unknown): Promise<unknown> {
  const input = (raw && typeof raw === "object" ? raw : {}) as Input;

  switch (name) {
    case "get_stock_snapshot": {
      const s = sym(input.symbol);
      const { data, error } = await db.from("stock_overview").select("*").eq("symbol", s).maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) throw new Error(`${s} is not in the covered universe (currently Nifty 50).`);
      const { data: sig } = await db.from("snapshots").select("signals").eq("symbol", s).maybeSingle();
      return { ...data, signals: sig?.signals ?? [] };
    }

    case "get_price_history": {
      const s = sym(input.symbol);
      const days = clampInt(input.days, 5, 250, 60);
      const [bars, ind] = await Promise.all([
        db.from("daily_bars").select("date,open,high,low,close,volume").eq("symbol", s).order("date", { ascending: false }).limit(days),
        db.from("indicators").select("date,sma20,sma50,sma200,rsi14,macd,macd_signal,atr14,bb_upper,bb_lower,vol_sma20").eq("symbol", s).order("date", { ascending: false }).limit(days),
      ]);
      if (bars.error) throw new Error(bars.error.message);
      if (ind.error) throw new Error(ind.error.message);
      if (!bars.data?.length) throw new Error(`No price history for ${s}.`);
      const byDate = new Map((ind.data ?? []).map((r) => [r.date, r]));
      const r2 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 100) / 100);
      const columns = ["date", "open", "high", "low", "close", "volume", "sma20", "sma50", "sma200", "rsi14", "macd", "macd_signal", "atr14", "bb_upper", "bb_lower", "vol_sma20"];
      const rows = bars.data.reverse().map((b) => {
        const i: Record<string, number | null> = byDate.get(b.date) ?? {};
        return [b.date, r2(b.open), r2(b.high), r2(b.low), r2(b.close), b.volume,
          r2(i.sma20), r2(i.sma50), r2(i.sma200), r2(i.rsi14), r2(i.macd), r2(i.macd_signal),
          r2(i.atr14), r2(i.bb_upper), r2(i.bb_lower), i.vol_sma20 == null ? null : Math.round(i.vol_sma20)];
      });
      return { symbol: s, columns, rows };
    }

    case "screen_stocks": {
      let q = db.from("stock_overview").select("*");
      if (typeof input.trend === "string" && TRENDS.includes(input.trend)) q = q.eq("trend", input.trend);
      if (typeof input.momentum === "string" && MOMENTUM.includes(input.momentum)) q = q.eq("momentum", input.momentum);
      if (typeof input.sector === "string" && input.sector.length < 80) q = q.eq("sector", input.sector);
      if (typeof input.max_pe === "number") q = q.lte("pe", input.max_pe).gt("pe", 0);
      if (typeof input.min_roe === "number") q = q.gte("roe", input.min_roe);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      let rows = (data ?? []).map(compactRow);
      if (typeof input.pattern === "string") {
        const key = input.pattern;
        rows = rows.filter((r) => r.patterns.includes(key));
      }
      const sortBy = typeof input.sort_by === "string" && SORTABLE.includes(input.sort_by) ? input.sort_by : "change_pct";
      const desc = input.descending !== false;
      rows.sort((a: any, b: any) => ((a[sortBy] ?? -Infinity) - (b[sortBy] ?? -Infinity)) * (desc ? -1 : 1));
      const limit = clampInt(input.limit, 1, 50, 15);
      return { matched: rows.length, rows: rows.slice(0, limit) };
    }

    case "compare_stocks": {
      const list = Array.isArray(input.symbols) ? [...new Set(input.symbols.map(sym))] : [];
      if (list.length < 2 || list.length > 6) throw new Error("Provide 2–6 symbols.");
      const { data, error } = await db.from("stock_overview").select("*").in("symbol", list);
      if (error) throw new Error(error.message);
      const found = (data ?? []).map(compactRow);
      const missing = list.filter((s) => !found.some((r) => r.symbol === s));
      return { rows: found, missing };
    }

    case "get_news": {
      const s = sym(input.symbol);
      const days = clampInt(input.days, 1, 30, 7);
      const limit = clampInt(input.limit, 1, 40, 20);
      let q = db.from("news_feed").select("*").eq("symbol", s).gte("confidence", 0.8)
        .gte("published_at", daysAgoIso(days)).order("published_at", { ascending: false }).limit(limit);
      if (typeof input.category === "string" && /^[a-z_]{2,20}$/.test(input.category)) q = q.eq("category", input.category);
      const [news, summary] = await Promise.all([q, db.from("news_summary").select("*").eq("symbol", s).maybeSingle()]);
      if (news.error) throw new Error(news.error.message);
      return { symbol: s, window_days: days, summary: summary.data ?? null, items: (news.data ?? []).map(newsRow) };
    }

    case "get_events": {
      if (typeof input.symbol === "string" && input.symbol) {
        const s = sym(input.symbol);
        const since = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
        const { data, error } = await db.from("corporate_events").select("type,date,session_date,detail")
          .eq("symbol", s).gte("date", since).order("date");
        if (error) throw new Error(error.message);
        return { symbol: s, events: data };
      }
      const days = clampInt(input.upcoming_days, 1, 60, 14);
      const today = new Date().toISOString().slice(0, 10);
      const until = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      const { data, error } = await db.from("corporate_events").select("symbol,type,date,session_date,detail")
        .gte("date", today).lte("date", until).order("date");
      if (error) throw new Error(error.message);
      return { window: [today, until], events: data };
    }

    case "search_news": {
      const qtext = typeof input.query === "string" ? input.query.trim() : "";
      if (qtext.length < 2 || qtext.length > 60) throw new Error("query must be 2–60 characters");
      const days = clampInt(input.days, 1, 30, 7);
      const pattern = `%${qtext.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const { data, error } = await db.from("news_feed").select("*").ilike("title", pattern).gte("confidence", 0.8)
        .gte("published_at", daysAgoIso(days)).order("published_at", { ascending: false }).limit(80);
      if (error) throw new Error(error.message);
      const byId = new Map<string, Record<string, any>>();
      for (const r of data ?? []) {
        const e = byId.get(r.id) ?? { ...newsRow(r), symbols: [] as string[] };
        e.symbols.push(r.symbol);
        byId.set(r.id, e);
      }
      return { query: qtext, window_days: days, items: [...byId.values()].slice(0, 30) };
    }

    default:
      throw new Error(`Unknown tool ${name}`);
  }
}
