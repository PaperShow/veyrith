import { Link } from "react-router-dom";
import { IndexStrip } from "../components/IndexStrip";
import { NewsList, dedupeSimilar } from "../components/NewsList";
import { data } from "../lib/data";
import { useAsync } from "../lib/useAsync";
import { StockTable } from "../components/StockTable";
import { CardTitle, ErrorNote, Label, Skeleton } from "../components/ui";
import { changeColor, longDate, pct, price } from "../lib/format";
import { latestAsOf, useMarketData } from "../lib/overview";
import type { OverviewRow } from "../lib/types";

function countBy(rows: OverviewRow[], key: "trend" | "momentum") {
  const m = new Map<string, number>();
  rows.forEach((r) => m.set(r[key], (m.get(r[key]) ?? 0) + 1));
  return m;
}

function SplitBar({ parts }: { parts: { label: string; n: number; color: string }[] }) {
  const total = parts.reduce((s, p) => s + p.n, 0) || 1;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-[5px]" aria-hidden="true">
        {parts.filter((p) => p.n > 0).map((p) => (
          <div key={p.label} style={{ width: `${(p.n / total) * 100}%`, background: p.color }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {parts.map((p) => (
          <span key={p.label} className="inline-flex items-center gap-1.5 text-xs text-soft">
            <span className="size-2 rounded-sm" style={{ background: p.color }} />
            {p.label} <span className="num text-fg">{p.n}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function Movers({ title, rows }: { title: string; rows: OverviewRow[] }) {
  return (
    <section className="card flex flex-col gap-2 px-5 py-[18px]">
      <CardTitle>{title}</CardTitle>
      <div className="flex flex-col">
        {rows.map((r) => (
          <Link
            key={r.symbol}
            to={`/analyze/${encodeURIComponent(r.symbol)}`}
            className="-mx-2 flex items-center justify-between gap-3 rounded-lg border-t border-line-soft px-2 py-2 hover:bg-panel-2"
          >
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{r.symbol}</span>
              <span className="truncate text-xs text-muted">{r.name}</span>
            </span>
            <span className="flex flex-col items-end">
              <span className="num">{price(r.last_close)}</span>
              <span className={`num text-xs ${changeColor(r.change_pct)}`}>{pct(r.change_pct)}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function MarketsPage() {
  const { overview } = useMarketData();
  const latest = useAsync(() => data.latestNews(), []);
  const upcoming = useAsync(() => data.upcomingEvents(45), []);
  const rows = overview.data ?? [];
  const trend = countBy(rows, "trend");
  const mom = countBy(rows, "momentum");
  const adv = rows.filter((r) => (r.change_pct ?? 0) > 0).length;
  const dec = rows.filter((r) => (r.change_pct ?? 0) < 0).length;
  const rsis = rows.map((r) => r.stats.rsi14).filter((x): x is number => x != null).sort((a, b) => a - b);
  const medianRsi = rsis.length ? rsis[Math.floor(rsis.length / 2)].toFixed(1) : "—";
  const byChange = [...rows].sort((a, b) => (b.change_pct ?? 0) - (a.change_pct ?? 0));
  const patternCounts = new Map<string, number>();
  rows.forEach((r) => r.patterns.forEach((p) => patternCounts.set(p.name, (patternCounts.get(p.name) ?? 0) + 1)));
  const topPatterns = [...patternCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Markets</h1>
          <Label className="text-[13px]">Nifty 50 · end of day {longDate(latestAsOf(rows))}</Label>
        </div>
      </div>
      <IndexStrip />
      {overview.error && <ErrorNote message={overview.error} />}
      {overview.loading ? (
        <Skeleton className="h-[400px] rounded-2xl" />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-[18px] xl:grid-cols-4">
            <section className="card flex flex-col gap-5 px-5 py-[18px] xl:col-span-3">
              <CardTitle aside={`${rows.length} stocks`}>Market internals</CardTitle>
              <div className="grid flex-1 grid-cols-1 content-center gap-x-8 gap-y-6 md:grid-cols-3">
                {[
                  { title: "Breadth", aside: "Today", headline: `${adv} up · ${dec} down`, parts: [
                    { label: "Advancing", n: adv, color: "#3FB48A" },
                    { label: "Declining", n: dec, color: "#E0764C" },
                    { label: "Flat", n: rows.length - adv - dec, color: "#3A414C" },
                  ] },
                  { title: "Trend", aside: "50 / 200-DMA", headline: `${trend.get("Uptrend") ?? 0} in uptrend`, parts: [
                    { label: "Uptrend", n: trend.get("Uptrend") ?? 0, color: "#3FB48A" },
                    { label: "Mixed", n: trend.get("Mixed") ?? 0, color: "#5F6876" },
                    { label: "Downtrend", n: trend.get("Downtrend") ?? 0, color: "#E0764C" },
                  ] },
                  { title: "Momentum", aside: "RSI 14", headline: `Median RSI ${medianRsi}`, parts: [
                    { label: "Overbought", n: mom.get("Overbought") ?? 0, color: "#F2CF7A" },
                    { label: "Firm", n: mom.get("Firm") ?? 0, color: "#3FB48A" },
                    { label: "Neutral", n: mom.get("Neutral") ?? 0, color: "#5F6876" },
                    { label: "Weak", n: mom.get("Weak") ?? 0, color: "#E0764C" },
                    { label: "Oversold", n: mom.get("Oversold") ?? 0, color: "#9C8CFF" },
                  ] },
                ].map((g) => (
                  <div key={g.title} className="flex flex-col gap-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-medium">{g.title}</span>
                      <Label>{g.aside}</Label>
                    </div>
                    <span className="num text-[22px] font-medium tracking-[-0.01em]">{g.headline}</span>
                    <SplitBar parts={g.parts} />
                  </div>
                ))}
              </div>
            </section>
            <section className="card flex flex-col gap-3 px-5 py-[18px]">
              <CardTitle aside="Stocks">Common patterns</CardTitle>
              <div className="flex flex-col">
                {topPatterns.map(([name, n]) => (
                  <div key={name} className="flex items-center justify-between border-t border-line-soft py-1.5 text-[13px]">
                    <span className="text-soft">{name}</span>
                    <span className="num">{n}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="grid grid-cols-1 gap-[18px] md:grid-cols-2">
            <Movers title="Top gainers" rows={byChange.slice(0, 5)} />
            <Movers title="Top losers" rows={byChange.slice(-5).reverse()} />
          </div>

          <div className="grid grid-cols-1 gap-[18px] xl:grid-cols-[2fr_1fr]">
            <section className="card flex min-w-0 flex-col gap-2 px-5 py-[18px]" aria-label="Latest news">
              <CardTitle aside="Nifty 50 · headlines">Latest news</CardTitle>
              {latest.loading ? <Skeleton className="h-40" /> : <NewsList items={dedupeSimilar(latest.data ?? []).slice(0, 12)} showSymbols empty="No headlines collected yet. Run the news collector." />}
            </section>
            <section className="card flex flex-col gap-2 px-5 py-[18px]" aria-label="Upcoming results">
              <CardTitle aside="Next 45 days">Upcoming results</CardTitle>
              {(upcoming.data ?? []).filter((e) => e.type === "results").length === 0 && (
                <p className="border-t border-line-soft pt-3 text-[13px] text-muted">No results dates announced in this window.</p>
              )}
              <div className="flex flex-col">
                {(upcoming.data ?? []).filter((e) => e.type === "results").slice(0, 14).map((e) => (
                  <Link
                    key={`${e.symbol}${e.date}`}
                    to={`/analyze/${encodeURIComponent(e.symbol!)}`}
                    className="-mx-2 flex items-center justify-between rounded-lg border-t border-line-soft px-2 py-2 text-[13px] hover:bg-panel-2"
                  >
                    <span className="font-medium">{e.symbol}</span>
                    <span className="num text-xs text-soft">{longDate(e.date)}</span>
                  </Link>
                ))}
              </div>
            </section>
          </div>

          <section className="card flex flex-col gap-3 px-2 py-[18px] sm:px-4">
            <div className="px-3"><CardTitle aside={`${rows.length} stocks`}>Nifty 50</CardTitle></div>
            <StockTable rows={rows} />
          </section>
        </>
      )}
    </>
  );
}
