import { useMemo, useState } from "react";
import { StockTable } from "../components/StockTable";
import { CardTitle, Chip, ErrorNote, Label, Skeleton } from "../components/ui";
import { useMarketData } from "../lib/overview";
import type { NewsSummary, OverviewRow } from "../lib/types";

interface Filters {
  trend: string;
  momentum: string;
  sector: string;
  pattern: string;
  rsiMin: string;
  rsiMax: string;
  peMax: string;
  roeMin: string; // percent
  resultsWithin: string; // days
  newsTone: string; // "", "positive", "negative", "active"
}

const EMPTY: Filters = { trend: "", momentum: "", sector: "", pattern: "", rsiMin: "", rsiMax: "", peMax: "", roeMin: "", resultsWithin: "", newsTone: "" };

const PRESETS: { name: string; hint: string; f: Partial<Filters> }[] = [
  { name: "Uptrend pullbacks", hint: "Uptrend, RSI 40–55", f: { trend: "Uptrend", rsiMin: "40", rsiMax: "55" } },
  { name: "Near 52-week high", hint: "Within 3% of the high", f: { pattern: "near_52w_high" } },
  { name: "Volatility squeeze", hint: "Bollinger width at 6-month low", f: { pattern: "bb_squeeze" } },
  { name: "Oversold, profitable", hint: "RSI ≤ 35, ROE ≥ 15%", f: { rsiMax: "35", roeMin: "15" } },
  { name: "Higher lows", hint: "Rising swing structure", f: { pattern: "higher_lows" } },
  { name: "Results within 30 days", hint: "Upcoming quarterly results", f: { resultsWithin: "30" } },
  { name: "Negative news (3d)", hint: "≥ 3 confidently negative headlines in 3 days", f: { newsTone: "negative" } },
];

const num = (s: string) => (s.trim() === "" ? null : Number(s));

function apply(rows: OverviewRow[], f: Filters, news: Map<string, NewsSummary> | null) {
  const rsiMin = num(f.rsiMin), rsiMax = num(f.rsiMax), peMax = num(f.peMax), roeMin = num(f.roeMin);
  const within = num(f.resultsWithin);
  const today = new Date().toISOString().slice(0, 10);
  const until = within != null ? new Date(Date.now() + within * 86_400_000).toISOString().slice(0, 10) : null;
  return rows.filter((r) => {
    const n = news?.get(r.symbol);
    if (until && !(n?.next_results && n.next_results >= today && n.next_results <= until)) return false;
    if (f.newsTone === "negative" && !(n && n.negative_3d >= 3)) return false;
    if (f.newsTone === "positive" && !(n && n.sentiment_3d != null && n.sentiment_3d > 0.2)) return false;
    if (f.newsTone === "active" && !(n && n.news_3d >= 10)) return false;
    if (f.trend && r.trend !== f.trend) return false;
    if (f.momentum && r.momentum !== f.momentum) return false;
    if (f.sector && r.sector !== f.sector) return false;
    if (f.pattern && !r.patterns.some((p) => p.key === f.pattern)) return false;
    const rsi = r.stats.rsi14;
    if (rsiMin != null && (rsi == null || rsi < rsiMin)) return false;
    if (rsiMax != null && (rsi == null || rsi > rsiMax)) return false;
    if (peMax != null && (r.pe == null || r.pe <= 0 || r.pe > peMax)) return false;
    if (roeMin != null && (r.roe == null || r.roe * 100 < roeMin)) return false;
    return true;
  });
}

const fieldCls =
  "h-10 w-full rounded-[10px] border border-line-2 bg-panel-2 px-3 text-[13px] text-fg outline-none focus:border-[#2E5C4E]";

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={fieldCls}>
        <option value="">Any</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

function NumberField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      <input type="number" inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className={`${fieldCls} num`} />
    </label>
  );
}

export function ScreenerPage() {
  const { overview, newsSummary } = useMarketData();
  const rows = overview.data ?? [];
  const [f, setF] = useState<Filters>(EMPTY);
  const set = (k: keyof Filters) => (v: string) => setF((p) => ({ ...p, [k]: v }));

  const sectors = useMemo(() => [...new Set(rows.map((r) => r.sector).filter(Boolean) as string[])].sort(), [rows]);
  const patterns = useMemo(() => {
    const m = new Map<string, string>();
    rows.forEach((r) => r.patterns.forEach((p) => m.set(p.key, p.name.replace(/^(Above|Below) 50-DMA$/, "50-DMA streak"))));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const results = useMemo(() => apply(rows, f, newsSummary.data), [rows, f, newsSummary.data]);
  const active = Object.values(f).some(Boolean);

  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Screener</h1>
        <Label className="text-[13px]">Filter Nifty 50 by computed state, patterns, fundamentals, news and results dates</Label>
      </div>

      <section className="card flex flex-col gap-5 px-5 py-[18px]">
        <div className="flex flex-wrap items-center gap-2">
          <Label className="mr-1">Presets</Label>
          {PRESETS.map((p) => {
            const on = Object.entries(p.f).every(([k, v]) => f[k as keyof Filters] === v);
            return (
              <span key={p.name} title={p.hint}>
                <Chip active={on} onClick={() => setF({ ...EMPTY, ...p.f })}>{p.name}</Chip>
              </span>
            );
          })}
          {active && (
            <button type="button" onClick={() => setF(EMPTY)} className="ml-auto cursor-pointer text-xs text-muted underline-offset-4 hover:text-fg hover:underline">
              Clear filters
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
          <Select label="Results within" value={f.resultsWithin} onChange={set("resultsWithin")} options={[["7", "7 days"], ["14", "14 days"], ["30", "30 days"], ["60", "60 days"]]} />
          <Select label="News (last 3 days)" value={f.newsTone} onChange={set("newsTone")} options={[["active", "Busy (≥ 10 headlines)"], ["positive", "Positive tone"], ["negative", "≥ 3 negative headlines"]]} />
        </div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4 xl:grid-cols-8">
          <Select label="Trend" value={f.trend} onChange={set("trend")} options={[["Uptrend", "Uptrend"], ["Mixed", "Mixed"], ["Downtrend", "Downtrend"]]} />
          <Select label="Momentum" value={f.momentum} onChange={set("momentum")} options={["Overbought", "Firm", "Neutral", "Weak", "Oversold"].map((m) => [m, m])} />
          <Select label="Sector" value={f.sector} onChange={set("sector")} options={sectors.map((s) => [s, s])} />
          <Select label="Pattern" value={f.pattern} onChange={set("pattern")} options={patterns} />
          <NumberField label="RSI min" value={f.rsiMin} onChange={set("rsiMin")} placeholder="0" />
          <NumberField label="RSI max" value={f.rsiMax} onChange={set("rsiMax")} placeholder="100" />
          <NumberField label="P/E max" value={f.peMax} onChange={set("peMax")} />
          <NumberField label="ROE min %" value={f.roeMin} onChange={set("roeMin")} />
        </div>
      </section>

      {overview.error && <ErrorNote message={overview.error} />}
      {overview.loading ? (
        <Skeleton className="h-[400px] rounded-2xl" />
      ) : (
        <section className="card flex flex-col gap-3 px-2 py-[18px] sm:px-4">
          <div className="px-3"><CardTitle aside={`${results.length} of ${rows.length}`}>Results</CardTitle></div>
          <StockTable rows={results} />
        </section>
      )}
    </>
  );
}
