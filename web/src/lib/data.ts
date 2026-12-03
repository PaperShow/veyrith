import { supabase } from "./supabase";
import type { CorporateEvent, IndexQuote, NewsItem, NewsSummary, OverviewRow, Series, StockDetail, StockNews } from "./types";

const HISTORY_SESSIONS = 750;
const INDICATOR_KEYS = [
  "sma20", "sma50", "sma200", "ema20", "rsi14", "macd", "macd_signal", "macd_hist",
  "atr14", "bb_upper", "bb_lower", "vol_sma20",
] as const;

/** Mirrors worker/veyrith_worker/store.py:file_key */
const fileKey = (symbol: string) => symbol.replace(/&/g, "_");

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(res.status === 404 ? "Not found" : `Request failed (${res.status})`);
  return res.json() as Promise<T>;
}

function must<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  if (r.data == null) throw new Error("Not found");
  return r.data;
}

export interface DataSource {
  indices(): Promise<IndexQuote[]>;
  overview(): Promise<OverviewRow[]>;
  stock(symbol: string): Promise<StockDetail>;
  /** News (confident matches only) and corporate events for one stock. */
  news(symbol: string): Promise<StockNews>;
  /** Latest headlines across the universe, each with its tagged symbols. */
  latestNews(): Promise<NewsItem[]>;
  /** Per-symbol rollup: next/last results, 3-day news counts and sentiment. */
  newsSummary(): Promise<NewsSummary[]>;
  /** Events from today forward. */
  upcomingEvents(days: number): Promise<CorporateEvent[]>;
}

const MIN_MATCH = 0.8;
const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const emptyNews: StockNews = { items: [], events: [] };

const demoSource: DataSource = {
  indices: () => getJson<IndexQuote[]>("/demo/indices.json"),
  overview: () => getJson<OverviewRow[]>("/demo/overview.json"),
  stock: (symbol) => getJson<StockDetail>(`/demo/stocks/${encodeURIComponent(fileKey(symbol))}.json`),
  async news(symbol) {
    const doc = await getJson<{ items: NewsItem[]; events: CorporateEvent[] }>(`/demo/news/${encodeURIComponent(fileKey(symbol))}.json`)
      .catch(() => emptyNews);
    return {
      items: doc.items.filter((i) => i.symbols?.some((m) => m.symbol === symbol && m.confidence >= MIN_MATCH)),
      events: doc.events,
    };
  },
  async latestNews() {
    const items = await getJson<NewsItem[]>("/demo/news/latest.json").catch(() => []);
    return items
      .map((i) => ({ ...i, symbols: i.symbols?.filter((m) => m.confidence >= MIN_MATCH) }))
      .filter((i) => i.symbols?.length);
  },
  newsSummary: () => getJson<NewsSummary[]>("/demo/news/summary.json").catch(() => []),
  async upcomingEvents(days) {
    const [rows, from, to] = [await getJson<OverviewRow[]>("/demo/overview.json"), isoDay(), isoDay(days)];
    const docs = await Promise.all(rows.map((r) => demoSource.news(r.symbol).then((d) => d.events.map((e) => ({ ...e, symbol: r.symbol })))));
    return docs.flat().filter((e) => e.date >= from && e.date <= to).sort((a, b) => a.date.localeCompare(b.date));
  },
};

function liveSource(): DataSource {
  const db = supabase!;
  return {
    async indices() {
      return must(await db.from("index_quotes").select("*").order("sort_order")) as IndexQuote[];
    },
    async overview() {
      return must(await db.from("stock_overview").select("*").order("symbol")) as OverviewRow[];
    },
    async stock(symbol) {
      const [inst, snap, fund, bars, ind] = await Promise.all([
        db.from("instruments").select("*").eq("symbol", symbol).maybeSingle(),
        db.from("snapshots").select("*").eq("symbol", symbol).maybeSingle(),
        db.from("fundamentals").select("*").eq("symbol", symbol).maybeSingle(),
        db.from("daily_bars").select("date,open,high,low,close,volume").eq("symbol", symbol)
          .order("date", { ascending: false }).limit(HISTORY_SESSIONS),
        db.from("indicators").select(["date", ...INDICATOR_KEYS].join(",")).eq("symbol", symbol)
          .order("date", { ascending: false }).limit(HISTORY_SESSIONS),
      ]);
      const barRows = must(bars).slice().reverse();
      const indByDate = new Map(
        (must(ind) as unknown as Record<string, number | string | null>[]).map((r) => [r.date as string, r]),
      );
      const series = {
        date: barRows.map((b) => b.date),
        open: barRows.map((b) => b.open),
        high: barRows.map((b) => b.high),
        low: barRows.map((b) => b.low),
        close: barRows.map((b) => b.close),
        volume: barRows.map((b) => b.volume),
      } as Series;
      for (const k of INDICATOR_KEYS) {
        series[k] = barRows.map((b) => (indByDate.get(b.date)?.[k] as number | null) ?? null);
      }
      return {
        instrument: must(inst),
        snapshot: must(snap),
        fundamentals: fund.data ?? null,
        series,
      } as StockDetail;
    },
    async news(symbol) {
      const since = isoDay(-400);
      const [items, events] = await Promise.all([
        db.from("news_feed").select("*").eq("symbol", symbol).gte("confidence", MIN_MATCH)
          .order("published_at", { ascending: false }).limit(150),
        db.from("corporate_events").select("type,date,session_date,detail").eq("symbol", symbol).gte("date", since).order("date"),
      ]);
      return { items: must(items) as NewsItem[], events: must(events) as CorporateEvent[] };
    },
    async latestNews() {
      const rows = must(
        await db.from("news_feed").select("*").gte("confidence", MIN_MATCH).order("published_at", { ascending: false }).limit(300),
      ) as (NewsItem & { symbol: string; confidence: number })[];
      const byId = new Map<string, NewsItem>();
      for (const r of rows) {
        const e = byId.get(r.id) ?? { ...r, symbols: [] };
        e.symbols!.push({ symbol: r.symbol, confidence: r.confidence });
        byId.set(r.id, e);
      }
      return [...byId.values()].slice(0, 150);
    },
    async newsSummary() {
      return must(await db.from("news_summary").select("*")) as NewsSummary[];
    },
    async upcomingEvents(days) {
      return must(
        await db.from("corporate_events").select("symbol,type,date,session_date,detail")
          .gte("date", isoDay()).lte("date", isoDay(days)).order("date"),
      ) as CorporateEvent[];
    },
  };
}

export const data: DataSource = supabase ? liveSource() : demoSource;
