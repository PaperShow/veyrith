import { AreaSeries, ColorType, LineSeries, TickMarkType, createChart, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Results as R, Trade } from "../../lib/backtests";
import { changeColor, int, longDate, pct, price } from "../../lib/format";
import { CardTitle, Label, Pill, Segmented } from "../ui";

const t = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) / 1000) as UTCTimestamp;
const lakh = (n: number | null | undefined) => (n == null ? "—" : n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : `₹${(n / 1e5).toFixed(2)} L`);
const fx = (n: number | null | undefined, d = 2) => (n == null ? "—" : n.toFixed(d));

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="card flex flex-col gap-2 px-[18px] py-4">
      <Label>{label}</Label>
      <span className={`num text-[22px] font-medium ${tone ?? ""}`}>{value}</span>
      {sub && <span className="text-[11px] text-muted">{sub}</span>}
    </div>
  );
}

function EquityChart({ r, scale }: { r: R; scale: "Linear" | "Log" }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current) return;
    const chart = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8B94A3",
        fontFamily: "JetBrains Mono, ui-monospace, monospace", fontSize: 11, attributionLogo: false,
        panes: { separatorColor: "#1C2128" },
      },
      grid: { vertLines: { color: "#151A20" }, horzLines: { color: "#151A20" } },
      rightPriceScale: { borderColor: "#20252D", mode: scale === "Log" ? 1 : 0 },
      // ~2,700 daily points must fit in ~800px, below the library's default 0.5px minimum.
      timeScale: {
        borderColor: "#20252D",
        minBarSpacing: 0.05,
        // Years and months only; day-of-month ticks are noise on a multi-year curve.
        tickMarkFormatter: (time: UTCTimestamp, type: TickMarkType) => {
          const d = new Date(time * 1000);
          if (type === TickMarkType.Year) return String(d.getUTCFullYear());
          if (type === TickMarkType.Month) return d.toLocaleString("en-IN", { month: "short", timeZone: "UTC" });
          return "";
        },
      },
      localization: { priceFormatter: (p: number) => (Math.abs(p) >= 1e5 ? lakh(p) : p.toFixed(1)) },
    });
    const e = r.equity;
    chart.addSeries(LineSeries, { color: "#8B94A3", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: "NIFTY 50" })
      .setData(e.dates.map((d, i) => ({ time: t(d), value: e.benchmark[i] })).filter((p) => p.value != null));
    chart.addSeries(LineSeries, { color: "#7CF0C8", lineWidth: 2, priceLineVisible: false, title: "Strategy" })
      .setData(e.dates.map((d, i) => ({ time: t(d), value: e.equity[i] })));
    chart.addSeries(AreaSeries, {
      lineColor: "#FF8A5B", topColor: "rgba(255,138,91,0.05)", bottomColor: "rgba(255,138,91,0.35)", lineWidth: 1,
      priceLineVisible: false, lastValueVisible: false, invertFilledArea: true,
      priceFormat: { type: "custom", formatter: (p: number) => `${p.toFixed(1)}%` },
    }, 1).setData(e.dates.map((d, i) => ({ time: t(d), value: e.drawdown[i] })));
    chart.panes()[1]?.setHeight(90);
    // Fit after layout: with autoSize the chart has no width until the next frame.
    const raf = requestAnimationFrame(() => chart.timeScale().fitContent());
    return () => {
      cancelAnimationFrame(raf);
      chart.remove();
    };
  }, [r, scale]);
  return <div ref={el} className="h-[380px]" role="img" aria-label="Strategy equity versus NIFTY 50, with drawdown" />;
}

const REASON_LABEL: Record<string, string> = { rule: "Exit rule", stop: "Stop", target: "Target", time: "Time stop", end: "End of test" };

function TradesTable({ trades }: { trades: Trade[] }) {
  const [showAll, setShowAll] = useState(false);
  const rows = useMemo(() => [...trades].reverse(), [trades]);
  const shown = showAll ? rows : rows.slice(0, 25);
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-xs text-muted">
              {["Stock", "Entry", "Exit", "Days", "Entry ₹", "Exit ₹", "P&L", "R", "Exit"].map((h, i) => (
                <th key={h} className={`border-b border-line px-3 py-2 font-medium ${i >= 3 && i <= 7 ? "text-right" : ""}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((tr, i) => (
              <tr key={i} className="hover:bg-panel-2">
                <td className="border-b border-line-soft px-3 py-2 font-medium">{tr.symbol}</td>
                <td className="num whitespace-nowrap border-b border-line-soft px-3 py-2 text-soft">{tr.entry_date}</td>
                <td className="num whitespace-nowrap border-b border-line-soft px-3 py-2 text-soft">{tr.exit_date}</td>
                <td className="num border-b border-line-soft px-3 py-2 text-right">{tr.hold}</td>
                <td className="num border-b border-line-soft px-3 py-2 text-right">{price(tr.entry_price)}</td>
                <td className="num border-b border-line-soft px-3 py-2 text-right">{price(tr.exit_price)}</td>
                <td className={`num border-b border-line-soft px-3 py-2 text-right ${changeColor(tr.pnl)}`}>{pct(tr.pnl_pct)}</td>
                <td className={`num border-b border-line-soft px-3 py-2 text-right ${changeColor(tr.r)}`}>{tr.r == null ? "—" : tr.r.toFixed(2)}</td>
                <td className="whitespace-nowrap border-b border-line-soft px-3 py-2 text-xs text-soft">{REASON_LABEL[tr.reason] ?? tr.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 25 && (
        <button type="button" onClick={() => setShowAll((v) => !v)} className="cursor-pointer self-start text-xs text-muted underline-offset-4 hover:text-fg hover:underline">
          {showAll ? "Show latest 25" : `Show all ${rows.length} trades`}
        </button>
      )}
    </>
  );
}

const COST_COLORS: Record<string, string> = {
  stt: "#7CF0C8", stamp: "#FF8A5B", dp: "#F2CF7A", exchange: "#9C8CFF", gst: "#6FA8FF", brokerage: "#C7CCD4", sebi: "#5F6876",
};
const COST_LABEL: Record<string, string> = {
  stt: "STT", stamp: "Stamp duty", dp: "DP charges", exchange: "Exchange charges", gst: "GST", brokerage: "Brokerage", sebi: "SEBI fee",
};

export function Results({ r }: { r: R }) {
  const m = r.metrics, b = r.benchmark_metrics;
  const [scale, setScale] = useState<"Linear" | "Log">("Linear");
  const wf = r.walk_forward;
  const costs = Object.entries(r.costs).filter(([, v]) => v > 0.5).sort((a, b2) => b2[1] - a[1]);
  const costTotal = costs.reduce((s, [, v]) => s + v, 0);

  return (
    <div className="flex flex-col gap-[18px]">
      <section aria-label="Key metrics" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <Tile label="CAGR" value={pct(m.cagr_pct)} sub={`NIFTY 50 ${pct(b.cagr_pct)}`} tone={changeColor(m.cagr_pct)} />
        <Tile label="Sharpe" value={fx(m.sharpe)} sub={`NIFTY 50 ${fx(b.sharpe)} · rf 6.5%`} />
        <Tile label="Max drawdown" value={pct(m.max_drawdown_pct, 1)} sub={`NIFTY 50 ${pct(b.max_drawdown_pct, 1)}`} tone="text-down-soft" />
        <Tile label="Win rate" value={m.win_rate_pct == null ? "—" : `${m.win_rate_pct.toFixed(1)}%`} sub={`Avg win ${fx(m.avg_win_r)}R · loss ${fx(m.avg_loss_r)}R`} />
        <Tile label="Profit factor" value={fx(m.profit_factor)} sub={`Expectancy ${fx(m.expectancy_r)}R`} />
        <Tile label="Trades" value={int(m.trades)} sub={`Avg hold ${fx(m.avg_hold_days, 1)}d · exposure ${fx(m.exposure_pct, 0)}%`} />
      </section>

      <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Equity curve">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <CardTitle>Equity curve</CardTitle>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted"><span className="h-0.5 w-3.5 bg-mint" />Strategy</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted"><span className="h-0.5 w-3.5 bg-muted" />NIFTY 50 (price)</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted"><span className="h-2 w-3.5 bg-[#5A3326]" />Drawdown</span>
          </div>
          <Segmented label="Scale" options={["Linear", "Log"] as const} value={scale} onChange={setScale} />
        </div>
        <EquityChart r={r} scale={scale} />
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
          <span>{longDate(r.period.start)} → {longDate(r.period.end)}</span>
          <span>Total return <span className={`num ${changeColor(m.total_return_pct)}`}>{pct(m.total_return_pct, 1)}</span></span>
          <span>Volatility <span className="num text-soft">{fx(m.volatility_pct, 1)}%</span></span>
          <span>Sortino <span className="num text-soft">{fx(m.sortino)}</span></span>
          <span>Longest drawdown <span className="num text-soft">{m.longest_drawdown_days} days</span></span>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-[18px] xl:grid-cols-2">
        {wf && (
          <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Walk-forward validation">
            <CardTitle aside={`Train ${wf.train_years}Y · Test ${wf.test_years}Y${wf.combinations > 1 ? ` · ${wf.combinations} combos` : ""}`}>
              Walk-forward
            </CardTitle>
            <div className="flex flex-wrap gap-2">
              <Pill tone={wf.summary.passed / Math.max(1, wf.summary.windows) >= 0.6 ? "positive" : "negative"}>
                {wf.summary.passed} / {wf.summary.windows} passed
              </Pill>
              <Pill tone="neutral">OOS CAGR {pct(wf.summary.oos_cagr_pct)}</Pill>
              <Pill tone="neutral">OOS Sharpe {fx(wf.summary.oos_sharpe)}</Pill>
              {wf.summary.param_changes != null && <Pill tone={wf.summary.param_changes > wf.summary.windows / 2 ? "warn" : "neutral"}>Params changed {wf.summary.param_changes}×</Pill>}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="text-xs text-muted">
                    <th className="border-b border-line px-2 py-2 text-left font-medium">Test year</th>
                    <th className="border-b border-line px-2 py-2 text-right font-medium">Return</th>
                    <th className="border-b border-line px-2 py-2 text-right font-medium">NIFTY</th>
                    <th className="border-b border-line px-2 py-2 text-right font-medium">Sharpe</th>
                    <th className="border-b border-line px-2 py-2 text-right font-medium">Trades</th>
                    <th className="border-b border-line px-2 py-2 text-left font-medium">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {wf.windows.map((w) => (
                    <tr key={w.test[0]} title={Object.keys(w.params).length ? `Chosen on train: ${JSON.stringify(w.params)}` : undefined}>
                      <td className="num border-b border-line-soft px-2 py-2">{w.test[0].slice(0, 4)}{w.test[1].slice(0, 4) !== w.test[0].slice(0, 4) ? `–${w.test[1].slice(2, 4)}` : ""}</td>
                      <td className={`num border-b border-line-soft px-2 py-2 text-right ${changeColor(w.test_return_pct)}`}>{pct(w.test_return_pct, 1)}</td>
                      <td className={`num border-b border-line-soft px-2 py-2 text-right ${changeColor(w.benchmark_return_pct)}`}>{pct(w.benchmark_return_pct, 1)}</td>
                      <td className="num border-b border-line-soft px-2 py-2 text-right">{fx(w.test_sharpe)}</td>
                      <td className="num border-b border-line-soft px-2 py-2 text-right">{w.test_trades}</td>
                      <td className="border-b border-line-soft px-2 py-2"><Pill tone={w.passed ? "positive" : "negative"}>{w.passed ? "Pass" : "Fail"}</Pill></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Year by year">
          <CardTitle aside="Strategy vs NIFTY 50">Year by year</CardTitle>
          <div className="flex flex-col">
            {r.yearly.map((y) => {
              const max = Math.max(...r.yearly.flatMap((x) => [Math.abs(x.strategy_pct ?? 0), Math.abs(x.benchmark_pct ?? 0)]), 1);
              return (
                <div key={y.year} className="grid grid-cols-[52px_1fr_64px_64px] items-center gap-3 border-t border-line-soft py-1.5 text-[13px]">
                  <span className="num text-soft">{y.year}{y.partial ? "*" : ""}</span>
                  <div className="flex flex-col gap-1" aria-hidden="true">
                    <div className="h-1.5 rounded-sm" style={{ width: `${(Math.abs(y.strategy_pct ?? 0) / max) * 100}%`, background: (y.strategy_pct ?? 0) >= 0 ? "#3FB48A" : "#E0764C" }} />
                    <div className="h-1.5 rounded-sm bg-[#3A414C]" style={{ width: `${(Math.abs(y.benchmark_pct ?? 0) / max) * 100}%` }} />
                  </div>
                  <span className={`num text-right ${changeColor(y.strategy_pct)}`}>{pct(y.strategy_pct, 1)}</span>
                  <span className="num text-right text-muted">{pct(y.benchmark_pct, 1)}</span>
                </div>
              );
            })}
          </div>
          <span className="text-[11px] text-muted">* partial year</span>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-[18px] xl:grid-cols-2">
        <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Costs">
          <CardTitle aside={`${int(m.trades)} trades`}>Where the costs went</CardTitle>
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-[5px]" aria-hidden="true">
            {costs.map(([k, v]) => <div key={k} style={{ width: `${(v / costTotal) * 100}%`, background: COST_COLORS[k] ?? "#5F6876" }} />)}
          </div>
          <div className="flex flex-col">
            {costs.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between border-t border-line-soft py-1.5 text-[13px]">
                <span className="inline-flex items-center gap-2 text-soft"><span className="size-2 rounded-sm" style={{ background: COST_COLORS[k] }} />{COST_LABEL[k] ?? k}</span>
                <span className="num">{lakh(v)}</span>
              </div>
            ))}
            <div className="flex items-center justify-between border-t border-line-soft py-1.5 text-[13px]">
              <span className="text-soft">Slippage (est.)</span>
              <span className="num">{lakh(m.slippage_est)}</span>
            </div>
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="font-semibold">Drag on CAGR</span>
            <span className="num text-down-soft">−{fx(m.cost_drag_pct)} pts</span>
          </div>
          <span className="text-[11px] text-muted">CAGR before costs and slippage: {pct(m.gross_cagr_pct)}</span>
        </section>

        <section className="card flex flex-col gap-2 border-[#4A3D1E] px-5 py-[18px]" aria-label="Limitations">
          <span className="text-xs font-semibold uppercase tracking-[0.06em] text-amber">Read before trusting these results</span>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13px] leading-relaxed text-soft">
            {r.warnings.map((w) => <li key={w}>{w}</li>)}
            <li>Signals use each day's close and fill at the next day's open; a gap through a stop fills at the open; if stop and target are both hit in one day, the stop is assumed first.</li>
          </ul>
          <span className="mt-auto pt-2 text-[11px] text-muted">Engine v{r.engine_version} · computed in {r.runtime_s}s · {r.universe.length} stocks</span>
        </section>
      </div>

      <section className="card flex min-w-0 flex-col gap-3 px-2 py-[18px] sm:px-4" aria-label="Trades">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3">
          <CardTitle>Trades</CardTitle>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(m.exit_reasons ?? {}).map(([k, v]) => <Pill key={k} tone="neutral">{REASON_LABEL[k] ?? k} {v}</Pill>)}
          </div>
        </div>
        <TradesTable trades={r.trades} />
      </section>
    </div>
  );
}
