import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { changeColor, inrCompact, pct, price, ratio } from "../lib/format";
import type { OverviewRow } from "../lib/types";
import { ArrowUpDown, StatePill } from "./ui";

type Col = {
  key: string;
  label: string;
  value: (r: OverviewRow) => number | string | null | undefined;
  render: (r: OverviewRow) => React.ReactNode;
  align?: "right";
};

const COLS: Col[] = [
  {
    key: "symbol", label: "Stock", value: (r) => r.symbol,
    render: (r) => (
      <Link to={`/analyze/${encodeURIComponent(r.symbol)}`} className="flex min-w-[160px] flex-col after:absolute after:inset-0">
        <span className="font-semibold text-fg">{r.symbol}</span>
        <span className="max-w-[220px] truncate text-xs text-muted">{r.name}</span>
      </Link>
    ),
  },
  { key: "sector", label: "Sector", value: (r) => r.sector, render: (r) => <span className="whitespace-nowrap text-soft">{r.sector}</span> },
  { key: "close", label: "Close", align: "right", value: (r) => r.last_close, render: (r) => <span className="num">{price(r.last_close)}</span> },
  { key: "chg", label: "1D", align: "right", value: (r) => r.change_pct, render: (r) => <span className={`num ${changeColor(r.change_pct)}`}>{pct(r.change_pct)}</span> },
  { key: "trend", label: "Trend", value: (r) => r.trend, render: (r) => <StatePill state={r.trend} /> },
  { key: "momentum", label: "Momentum", value: (r) => r.momentum, render: (r) => <StatePill state={r.momentum} /> },
  { key: "rsi", label: "RSI", align: "right", value: (r) => r.stats.rsi14, render: (r) => <span className="num">{ratio(r.stats.rsi14, 1)}</span> },
  { key: "r1m", label: "1M", align: "right", value: (r) => r.stats.ret_1m, render: (r) => <span className={`num ${changeColor(r.stats.ret_1m)}`}>{pct(r.stats.ret_1m, 1)}</span> },
  { key: "r1y", label: "1Y", align: "right", value: (r) => r.stats.ret_1y, render: (r) => <span className={`num ${changeColor(r.stats.ret_1y)}`}>{pct(r.stats.ret_1y, 1)}</span> },
  { key: "d200", label: "vs 200D", align: "right", value: (r) => r.stats.dist_sma200_pct, render: (r) => <span className={`num ${changeColor(r.stats.dist_sma200_pct)}`}>{pct(r.stats.dist_sma200_pct, 1)}</span> },
  { key: "mcap", label: "Mkt cap", align: "right", value: (r) => r.market_cap, render: (r) => <span className="num whitespace-nowrap">{inrCompact(r.market_cap)}</span> },
  { key: "pe", label: "P/E", align: "right", value: (r) => r.pe, render: (r) => <span className="num">{ratio(r.pe, 1)}</span> },
  {
    key: "patterns", label: "Patterns", value: (r) => r.patterns.length,
    render: (r) => (
      <span className="block max-w-[200px] truncate text-xs text-soft" title={r.patterns.map((p) => p.name).join(", ")}>
        {r.patterns.length ? r.patterns.map((p) => p.name).join(", ") : "—"}
      </span>
    ),
  },
];

export function StockTable({ rows, initialSort = "mcap" }: { rows: OverviewRow[]; initialSort?: string }) {
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: initialSort, desc: true });

  const sorted = useMemo(() => {
    const col = COLS.find((c) => c.key === sort.key) ?? COLS[0];
    return [...rows].sort((a, b) => {
      const va = col.value(a), vb = col.value(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
      return sort.desc ? -cmp : cmp;
    });
  }, [rows, sort]);

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            {COLS.map((c) => (
              <th
                key={c.key}
                aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"}
                className={`border-b border-line px-3 py-2.5 text-xs font-medium text-muted ${c.align === "right" ? "text-right" : "text-left"}`}
              >
                <button
                  type="button"
                  onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.key !== "symbol" && c.key !== "sector" }))}
                  className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap hover:text-soft ${sort.key === c.key ? "text-soft" : ""}`}
                >
                  {c.label}
                  <ArrowUpDown className={sort.key === c.key ? "opacity-100" : "opacity-40"} />
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.symbol} className="relative transition-colors hover:bg-panel-2">
              {COLS.map((c) => (
                <td key={c.key} className={`border-b border-line-soft px-3 py-2.5 ${c.align === "right" ? "text-right" : ""}`}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {sorted.length === 0 && <p className="px-3 py-8 text-center text-[13px] text-muted">No stocks match these filters.</p>}
    </div>
  );
}
