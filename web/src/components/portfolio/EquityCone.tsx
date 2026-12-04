import { ColorType, LineSeries, LineStyle, createChart, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef } from "react";
import { cone, type Baseline, type DailyRow } from "../../lib/portfolio";
import { lakh } from "./shared";

const t = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) / 1000) as UTCTimestamp;

/** Paper equity against the range the backtest leads us to expect (5th–95th percentile cone). */
export function EquityCone({ daily, capital, baseline }: { daily: DailyRow[]; capital: number; baseline: Baseline | null }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current || daily.length === 0) return;
    const chart = createChart(el.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8B94A3",
        fontFamily: "JetBrains Mono, ui-monospace, monospace", fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: "#151A20" }, horzLines: { color: "#151A20" } },
      rightPriceScale: { borderColor: "#20252D" },
      timeScale: { borderColor: "#20252D" },
      localization: { priceFormatter: (p: number) => lakh(p) },
    });
    const pts = daily.map((d, i) => ({ d: d.session_date, eq: d.equity, c: cone(capital, baseline, i + 1) }));
    const band = { lineWidth: 1 as const, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    chart.addSeries(LineSeries, { ...band, color: "#3A414C", lineStyle: LineStyle.Dashed, title: "95%" })
      .setData(pts.map((p) => ({ time: t(p.d), value: p.c.hi })));
    chart.addSeries(LineSeries, { ...band, color: "#5F6876", lineStyle: LineStyle.Dotted, title: "Expected" })
      .setData(pts.map((p) => ({ time: t(p.d), value: p.c.mid })));
    chart.addSeries(LineSeries, { ...band, color: "#3A414C", lineStyle: LineStyle.Dashed, title: "5%" })
      .setData(pts.map((p) => ({ time: t(p.d), value: p.c.lo })));
    chart.addSeries(LineSeries, { color: "#7CF0C8", lineWidth: 2, priceLineVisible: false, title: "Paper" })
      .setData(pts.map((p) => ({ time: t(p.d), value: p.eq })));
    const raf = requestAnimationFrame(() => chart.timeScale().fitContent());
    return () => {
      cancelAnimationFrame(raf);
      chart.remove();
    };
  }, [daily, capital, baseline]);

  if (daily.length === 0) {
    return <div className="grid h-[260px] place-items-center rounded-xl border border-dashed border-line-2 text-[13px] text-muted">The equity curve starts after the first session is processed.</div>;
  }
  return <div ref={el} className="h-[260px]" role="img" aria-label="Paper equity versus the expected range from the backtest" />;
}
