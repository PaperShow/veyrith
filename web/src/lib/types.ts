export type Bias = "positive" | "negative" | "neutral";

export interface Pattern {
  key: string;
  name: string;
  detail: string;
  bias: Bias;
  date: string;
}

export interface Signal {
  key: string;
  name: string;
  state: string;
  detail: string;
}

export interface SnapshotStats {
  high_52w: number | null;
  low_52w: number | null;
  ret_1w: number | null;
  ret_1m: number | null;
  ret_3m: number | null;
  ret_6m: number | null;
  ret_1y: number | null;
  avg_volume_20d: number | null;
  atr_pct: number | null;
  rsi14: number | null;
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  dist_sma50_pct: number | null;
  dist_sma200_pct: number | null;
  updown_volume_ratio: number | null;
}

export interface Snapshot {
  symbol: string;
  as_of: string;
  last_close: number;
  change: number | null;
  change_pct: number | null;
  trend: string;
  momentum: string;
  volatility: string;
  volume_state: string;
  support: number | null;
  resistance: number | null;
  signals: Signal[];
  patterns: Pattern[];
  stats: SnapshotStats;
}

export interface Fundamentals {
  market_cap: number | null;
  pe: number | null;
  pb: number | null;
  roe: number | null;
  debt_to_equity: number | null;
  revenue_growth: number | null;
  earnings_growth: number | null;
  profit_margin: number | null;
  dividend_yield: number | null;
  beta: number | null;
  book_value: number | null;
}

export interface Instrument {
  symbol: string;
  name: string;
  sector: string | null;
  industry?: string | null;
  exchange: string;
  indices: string[];
}

/** Column-oriented daily series (oldest first). Indicator arrays align with `date`. */
export interface Series {
  date: string[];
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
  sma20: (number | null)[];
  sma50: (number | null)[];
  sma200: (number | null)[];
  ema20: (number | null)[];
  rsi14: (number | null)[];
  macd: (number | null)[];
  macd_signal: (number | null)[];
  macd_hist: (number | null)[];
  atr14: (number | null)[];
  bb_upper: (number | null)[];
  bb_lower: (number | null)[];
  vol_sma20: (number | null)[];
}

export interface StockDetail {
  instrument: Instrument;
  snapshot: Snapshot;
  fundamentals: Fundamentals | null;
  series: Series;
}

/** One row per stock for Markets / Screener. */
export interface OverviewRow
  extends Pick<Instrument, "symbol" | "name" | "sector" | "exchange" | "indices">,
    Pick<Snapshot, "as_of" | "last_close" | "change" | "change_pct" | "trend" | "momentum" | "volatility" | "volume_state" | "support" | "resistance" | "patterns" | "stats">,
    Partial<Pick<Fundamentals, "market_cap" | "pe" | "pb" | "roe" | "debt_to_equity" | "revenue_growth" | "earnings_growth" | "dividend_yield" | "beta">> {}

export interface NewsItem {
  id: string;
  title: string;
  url: string;
  source: string;
  published_at: string;
  session_date: string;
  category: string;
  sentiment_score: number | null;
  sentiment_label: "positive" | "negative" | "neutral" | null;
  symbols?: { symbol: string; confidence: number }[];
}

export interface CorporateEvent {
  symbol?: string;
  type: "results" | "ex_dividend";
  date: string;
  session_date: string;
  detail: string | null;
}

export interface NewsSummary {
  symbol: string;
  next_results: string | null;
  last_results: string | null;
  next_ex_dividend: string | null;
  last_ex_dividend: string | null;
  news_3d: number;
  negative_3d: number;
  sentiment_3d: number | null;
  sentiment_7d: number | null;
}

export interface StockNews {
  items: NewsItem[];
  events: CorporateEvent[];
}

export interface IndexQuote {
  symbol: string;
  name: string;
  exchange: string;
  last: number;
  change: number | null;
  change_pct: number | null;
  as_of: string;
}
