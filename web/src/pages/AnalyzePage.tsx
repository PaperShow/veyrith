import { useMemo, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { AnalystPanel } from "../components/AnalystPanel";
import { IndexStrip } from "../components/IndexStrip";
import { OVERLAY_COLORS, PriceChart, type ChartMode, type Overlay } from "../components/PriceChart";
import {
  CardTitle, Chip, ErrorNote, Label, OutlinePill, Pill, Segmented, Skeleton, StatePill,
  TrendDownIcon, TrendIcon, DotIcon,
} from "../components/ui";
import { data } from "../lib/data";
import {
  changeColor, fracPct, inrCompact, longDate, pct, price, ratio, rupees, signed, volume,
} from "../lib/format";
import type { Fundamentals, Pattern, StockDetail } from "../lib/types";
import { useAsync } from "../lib/useAsync";
import { isDemo } from "../lib/supabase";

const RANGES = { "1M": 22, "3M": 66, "6M": 128, "1Y": 252, "3Y": 750 } as const;
type Range = keyof typeof RANGES;

export function AnalyzeRedirect() {
  return <Navigate to="/analyze/RELIANCE" replace />;
}

export function AnalyzePage() {
  const { symbol = "RELIANCE" } = useParams();
  const sym = decodeURIComponent(symbol).toUpperCase();
  const stock = useAsync(() => data.stock(sym), [sym]);

  return (
    <>
      <IndexStrip />
      <div className="flex flex-wrap items-start gap-[18px]">
        <div className="flex min-w-0 flex-[999_1_640px] flex-col gap-[18px]">
          {stock.error && (
            <ErrorNote message={stock.error === "Not found" ? `${sym} isn't in the covered universe yet (Nifty 50).` : stock.error} />
          )}
          {stock.loading && !stock.data && (
            <>
              <Skeleton className="h-[190px] rounded-2xl" />
              <Skeleton className="h-[520px] rounded-2xl" />
            </>
          )}
          {stock.data && <StockView key={sym} stock={stock.data} />}
        </div>
        <AnalystPanel symbol={sym} />
      </div>
    </>
  );
}

function StockView({ stock }: { stock: StockDetail }) {
  const { instrument: inst, snapshot: snap, fundamentals: f, series } = stock;
  const st = snap.stats;

  const [mode, setMode] = useState<ChartMode>("Candles");
  const [range, setRange] = useState<Range>("6M");
  const [overlays, setOverlays] = useState<Set<Overlay>>(() => new Set<Overlay>(["sma20", "sma50"]));
  const [showRsi, setShowRsi] = useState(true);
  const [showLevels, setShowLevels] = useState(true);

  const toggle = (o: Overlay) =>
    setOverlays((prev) => {
      const next = new Set(prev);
      if (next.has(o)) next.delete(o);
      else next.add(o);
      return next;
    });

  const rangePct = useMemo(() => {
    if (st.high_52w == null || st.low_52w == null || st.high_52w === st.low_52w) return null;
    return Math.min(100, Math.max(0, ((snap.last_close - st.low_52w) / (st.high_52w - st.low_52w)) * 100));
  }, [snap.last_close, st.high_52w, st.low_52w]);

  return (
    <>
      {/* Header */}
      <section className="card flex flex-col gap-5 px-6 py-[22px]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="grid size-12 shrink-0 place-items-center rounded-xl border border-line-2 bg-panel-3 text-[13px] font-bold text-soft">
              {inst.symbol.slice(0, 4)}
            </span>
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-[22px] font-semibold tracking-[-0.01em]">{inst.symbol}</h1>
                <OutlinePill>{inst.exchange}</OutlinePill>
                {inst.sector && <OutlinePill>{inst.sector}</OutlinePill>}
                {isDemo && <Pill tone="warn">Local data</Pill>}
              </div>
              <span className="text-[13px] text-muted">{inst.name}</span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="num text-3xl font-medium tracking-[-0.02em]">{rupees(snap.last_close)}</span>
            <span className={`num text-[13px] ${changeColor(snap.change)}`}>
              {signed(snap.change)} ({pct(snap.change_pct)}) · {longDate(snap.as_of)}
            </span>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-4 border-t border-[#1C2128] pt-[18px] sm:grid-cols-3 xl:grid-cols-6">
          <Stat label="Market cap" value={inrCompact(f?.market_cap)} />
          <Stat label="P/E (TTM)" value={ratio(f?.pe, 1)} />
          <Stat label="Avg volume (20D)" value={volume(st.avg_volume_20d)} />
          <Stat label="ATR % (14)" value={st.atr_pct == null ? "—" : `${st.atr_pct.toFixed(2)}%`} />
          <div className="col-span-2 flex min-w-0 flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label>52-week range</Label>
              <Label className="num">{price(st.low_52w)} – {price(st.high_52w)}</Label>
            </div>
            {rangePct != null && (
              <div className="relative mt-1.5 h-1.5 rounded-sm bg-[#1E242C]" aria-hidden="true">
                <div className="absolute inset-y-0 left-0 rounded-sm bg-[#2E5C4E]" style={{ width: `${rangePct}%` }} />
                <div className="absolute -top-1 h-3.5 w-[3px] -translate-x-px rounded-sm bg-mint" style={{ left: `${rangePct}%` }} />
              </div>
            )}
          </div>
        </dl>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {([["1W", st.ret_1w], ["1M", st.ret_1m], ["3M", st.ret_3m], ["6M", st.ret_6m], ["1Y", st.ret_1y]] as const).map(
            ([k, v]) => (
              <span key={k} className="flex items-baseline gap-2">
                <Label>{k}</Label>
                <span className={`num text-[13px] ${changeColor(v)}`}>{pct(v)}</span>
              </span>
            ),
          )}
        </div>
      </section>

      {/* Chart */}
      <section className="card flex flex-col gap-3.5 px-5 pb-4 pt-[18px]" aria-label="Price chart">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented label="Chart type" options={["Candles", "Line"] as const} value={mode} onChange={setMode} />
            <Chip active={overlays.has("sma20")} onClick={() => toggle("sma20")} swatch={OVERLAY_COLORS.sma20}>SMA 20</Chip>
            <Chip active={overlays.has("sma50")} onClick={() => toggle("sma50")} swatch={OVERLAY_COLORS.sma50}>SMA 50</Chip>
            <Chip active={overlays.has("sma200")} onClick={() => toggle("sma200")} swatch={OVERLAY_COLORS.sma200}>SMA 200</Chip>
            <Chip active={overlays.has("bb")} onClick={() => toggle("bb")} swatch={OVERLAY_COLORS.bb}>Bollinger</Chip>
            <Chip active={showRsi} onClick={() => setShowRsi((v) => !v)}>RSI 14</Chip>
            <Chip active={showLevels} onClick={() => setShowLevels((v) => !v)}>S / R levels</Chip>
          </div>
          <Segmented label="Range" options={Object.keys(RANGES) as Range[]} value={range} onChange={setRange} />
        </div>
        <PriceChart
          series={series}
          snapshot={snap}
          mode={mode}
          overlays={overlays}
          sessions={RANGES[range]}
          showRsi={showRsi}
          showLevels={showLevels}
        />
      </section>

      {/* Reads */}
      <div className="grid grid-cols-1 gap-[18px] md:grid-cols-2 2xl:grid-cols-3">
        <section className="card flex flex-col gap-3.5 px-5 py-[18px]">
          <CardTitle aside="Quant engine">Technical read</CardTitle>
          <div className="flex flex-col">
            {snap.signals.map((s) => (
              <div key={s.key} className="flex items-center justify-between gap-3 border-t border-line-soft py-2.5">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{s.name}</span>
                  <Label>{s.detail}</Label>
                </div>
                <StatePill state={s.state} />
              </div>
            ))}
            <div className="flex items-center justify-between gap-3 border-t border-line-soft py-2.5">
              <div className="flex flex-col gap-0.5">
                <span className="font-medium">Levels</span>
                <Label>Nearest swing points, ~6 months</Label>
              </div>
              <div className="num flex flex-col items-end text-xs">
                <span className="text-down-soft">R {price(snap.resistance)}</span>
                <span className="text-mint-soft">S {price(snap.support)}</span>
              </div>
            </div>
          </div>
        </section>

        <FundamentalsCard f={stock.fundamentals} />

        <section className="card flex flex-col gap-3.5 px-5 py-[18px] md:col-span-2 2xl:col-span-1">
          <CardTitle aside="Last ~6 months">Patterns detected</CardTitle>
          {snap.patterns.length === 0 ? (
            <p className="border-t border-line-soft pt-3 text-[13px] text-muted">No notable patterns right now.</p>
          ) : (
            <div className="flex flex-col">
              {snap.patterns.map((p) => <PatternRow key={p.key} p={p} />)}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <dt><Label>{label}</Label></dt>
      <dd className="num text-[15px]">{value}</dd>
    </div>
  );
}

function PatternRow({ p }: { p: Pattern }) {
  const Icon = p.bias === "positive" ? TrendIcon : p.bias === "negative" ? TrendDownIcon : DotIcon;
  const color = p.bias === "positive" ? "text-mint-soft" : p.bias === "negative" ? "text-down-soft" : "text-soft";
  return (
    <div className="flex gap-3 border-t border-line-soft py-2.5">
      <span className={`grid size-8 shrink-0 place-items-center rounded-[9px] border border-line-2 bg-[#171C23] ${color}`}>
        <Icon />
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{p.name}</span>
        <Label>{p.detail}</Label>
      </div>
    </div>
  );
}

function FundamentalsCard({ f }: { f: Fundamentals | null }) {
  const rows: [string, string][] = f
    ? [
        ["P/E", ratio(f.pe, 1)],
        ["P/B", ratio(f.pb, 2)],
        ["ROE", fracPct(f.roe)],
        ["Debt / Equity", f.debt_to_equity == null ? "—" : `${f.debt_to_equity.toFixed(2)}×`],
        ["Revenue growth (YoY)", fracPct(f.revenue_growth)],
        ["Earnings growth (YoY)", fracPct(f.earnings_growth)],
        ["Net margin", fracPct(f.profit_margin)],
        ["Dividend yield", fracPct(f.dividend_yield, 2)],
        ["Beta", ratio(f.beta, 2)],
      ]
    : [];
  return (
    <section className="card flex flex-col gap-3.5 px-5 py-[18px]">
      <CardTitle aside="Latest reported">Fundamentals</CardTitle>
      {rows.length === 0 ? (
        <p className="border-t border-line-soft pt-3 text-[13px] text-muted">Fundamentals unavailable for this stock.</p>
      ) : (
        <dl className="flex flex-col">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-3 border-t border-line-soft py-2">
              <dt className="text-soft">{k}</dt>
              <dd className="num">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
