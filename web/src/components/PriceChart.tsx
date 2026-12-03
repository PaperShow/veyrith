import {
  CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, createChart, createSeriesMarkers,
  type IChartApi, type LineData, type SeriesMarker, type Time, type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import { changeColor, longDate, pct, price, volume as fmtVolume } from "../lib/format";
import type { CorporateEvent, Series, Snapshot } from "../lib/types";

export type ChartMode = "Candles" | "Line";
export type Overlay = "sma20" | "sma50" | "sma200" | "bb";

export const OVERLAY_COLORS: Record<Overlay, string> = {
  sma20: "#F2CF7A",
  sma50: "#9C8CFF",
  sma200: "#6FA8FF",
  bb: "#5F6876",
};

const UP = "#5BE3B0";
const DOWN = "#FF8A5B";

const toTime = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) / 1000) as UTCTimestamp;

function line(series: Series, key: keyof Series): LineData<Time>[] {
  const vals = series[key] as (number | null)[];
  const out: LineData<Time>[] = [];
  vals.forEach((v, i) => {
    if (v != null) out.push({ time: toTime(series.date[i]), value: v });
  });
  return out;
}

interface Props {
  series: Series;
  snapshot: Snapshot;
  mode: ChartMode;
  overlays: Set<Overlay>;
  sessions: number;
  showRsi: boolean;
  showLevels: boolean;
  /** Results / ex-dividend events, drawn at the first session that could react. */
  events?: CorporateEvent[];
}

export function PriceChart({ series, snapshot, mode, overlays, sessions, showRsi, showLevels, events = [] }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const last = series.date.length - 1;
  const [hover, setHover] = useState<number>(last);

  const dateIndex = useMemo(() => new Map(series.date.map((d, i) => [toTime(d) as number, i])), [series]);

  useEffect(() => {
    if (!el.current) return;
    const chart = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#8B94A3",
        fontFamily: "JetBrains Mono, ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
        panes: { separatorColor: "#1C2128", separatorHoverColor: "#262C35", enableResize: true },
      },
      grid: { vertLines: { color: "#151A20" }, horzLines: { color: "#151A20" } },
      rightPriceScale: { borderColor: "#20252D" },
      timeScale: { borderColor: "#20252D", rightOffset: 4, minBarSpacing: 2 },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#5F6876", labelBackgroundColor: "#232A33" },
        horzLine: { color: "#5F6876", labelBackgroundColor: "#232A33" },
      },
      localization: { priceFormatter: (p: number) => price(p) },
    });
    chartRef.current = chart;

    // Main price series
    const main =
      mode === "Candles"
        ? chart.addSeries(CandlestickSeries, {
            upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN,
            priceLineVisible: false,
          })
        : chart.addSeries(LineSeries, { color: "#7CF0C8", lineWidth: 2, priceLineVisible: false });

    if (mode === "Candles") {
      (main as ReturnType<typeof chart.addSeries<"Candlestick">>).setData(
        series.date.map((d, i) => ({
          time: toTime(d), open: series.open[i], high: series.high[i], low: series.low[i], close: series.close[i],
        })),
      );
    } else {
      (main as ReturnType<typeof chart.addSeries<"Line">>).setData(line(series, "close"));
    }

    // Overlays
    for (const key of ["sma20", "sma50", "sma200"] as const) {
      if (!overlays.has(key)) continue;
      chart
        .addSeries(LineSeries, {
          color: OVERLAY_COLORS[key], lineWidth: 1, priceLineVisible: false, lastValueVisible: false,
          crosshairMarkerVisible: false,
        })
        .setData(line(series, key));
    }
    if (overlays.has("bb")) {
      for (const key of ["bb_upper", "bb_lower"] as const) {
        chart
          .addSeries(LineSeries, {
            color: OVERLAY_COLORS.bb, lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false,
            lastValueVisible: false, crosshairMarkerVisible: false,
          })
          .setData(line(series, key));
      }
    }

    // Support / resistance from the quant engine
    if (showLevels) {
      if (snapshot.support != null)
        main.createPriceLine({
          price: snapshot.support, color: "#7CF0C8", lineStyle: LineStyle.SparseDotted, lineWidth: 1,
          axisLabelVisible: true, title: "S", axisLabelColor: "#16302A", axisLabelTextColor: "#9AF3D3",
        });
      if (snapshot.resistance != null)
        main.createPriceLine({
          price: snapshot.resistance, color: "#FF8A5B", lineStyle: LineStyle.SparseDotted, lineWidth: 1,
          axisLabelVisible: true, title: "R", axisLabelColor: "#3A2219", axisLabelTextColor: "#FFB394",
        });
    }

    // Corporate events: R = results, D = ex-dividend (only on dates with a bar)
    if (events.length) {
      const markers: SeriesMarker<Time>[] = events
        .filter((e) => dateIndex.has(toTime(e.session_date) as number))
        .map((e) => ({
          time: toTime(e.session_date),
          position: "aboveBar" as const,
          shape: "circle" as const,
          color: e.type === "results" ? "#9C8CFF" : "#F2CF7A",
          text: e.type === "results" ? "R" : "D",
          size: 0.6,
        }));
      if (markers.length) createSeriesMarkers(main, markers);
    }

    // Volume (overlay at the bottom of the price pane)
    const vol = chart.addSeries(HistogramSeries, {
      priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false,
    });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    vol.setData(
      series.date.map((d, i) => ({
        time: toTime(d),
        value: series.volume[i],
        color: i > 0 && series.close[i] < series.close[i - 1] ? "#5A3326" : "#2E5C4E",
      })),
    );

    // RSI pane
    if (showRsi) {
      const rsi = chart.addSeries(
        LineSeries,
        { color: "#B6BDC8", lineWidth: 1, priceLineVisible: false, lastValueVisible: true },
        1,
      );
      rsi.setData(line(series, "rsi14"));
      for (const lvl of [70, 30])
        rsi.createPriceLine({ price: lvl, color: "#2A3039", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false });
      chart.panes()[1]?.setHeight(110);
    }

    chart.subscribeCrosshairMove((p) => {
      const idx = p.time != null ? dateIndex.get(p.time as number) : undefined;
      setHover(idx ?? series.date.length - 1);
    });

    const n = series.date.length;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - sessions), to: n + 3 });

    return () => {
      chart.remove();
      chartRef.current = null;
    };
    // sessions is applied separately below so range changes don't rebuild the chart
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, snapshot, mode, overlays, showRsi, showLevels, dateIndex, events]);

  useEffect(() => {
    const n = series.date.length;
    chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - sessions), to: n + 3 });
  }, [sessions, series]);

  const i = Math.min(hover, last);
  const chg = i > 0 ? (series.close[i] / series.close[i - 1] - 1) * 100 : null;

  return (
    <div className="relative">
      <div className="pointer-events-none absolute left-1 top-1 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-panel/80 px-2 py-1 text-[11px] backdrop-blur-sm">
        <span className="text-muted">{longDate(series.date[i])}</span>
        <span className="num"><span className="text-muted">O </span>{price(series.open[i])}</span>
        <span className="num"><span className="text-muted">H </span>{price(series.high[i])}</span>
        <span className="num"><span className="text-muted">L </span>{price(series.low[i])}</span>
        <span className="num"><span className="text-muted">C </span>{price(series.close[i])}</span>
        <span className={`num ${changeColor(chg)}`}>{pct(chg)}</span>
        <span className="num"><span className="text-muted">Vol </span>{fmtVolume(series.volume[i])}</span>
        {showRsi && series.rsi14[i] != null && (
          <span className="num"><span className="text-muted">RSI </span>{series.rsi14[i]!.toFixed(1)}</span>
        )}
      </div>
      <div
        ref={el}
        className={showRsi ? "h-[460px]" : "h-[360px]"}
        role="img"
        aria-label={`${snapshot.symbol} daily price chart with volume${showRsi ? " and RSI" : ""}`}
      />
    </div>
  );
}
