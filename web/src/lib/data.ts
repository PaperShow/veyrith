import { supabase } from "./supabase";
import type { IndexQuote, OverviewRow, Series, StockDetail } from "./types";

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
}

const demoSource: DataSource = {
  indices: () => getJson<IndexQuote[]>("/demo/indices.json"),
  overview: () => getJson<OverviewRow[]>("/demo/overview.json"),
  stock: (symbol) => getJson<StockDetail>(`/demo/stocks/${encodeURIComponent(fileKey(symbol))}.json`),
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
  };
}

export const data: DataSource = supabase ? liveSource() : demoSource;
