import { Fragment, useMemo, useState } from "react";
import { changeColor, int, pct, price, shortDate } from "../../lib/format";
import {
  DEFAULT_LIMITS, cone, paperStats, setDeploymentStatus,
  type Deployment, type DeploymentDetail as Detail, type Order, type RiskEvent,
} from "../../lib/portfolio";
import { CardTitle, Label, Pill, Segmented, SparkIcon } from "../ui";
import { EquityCone } from "./EquityCone";
import { GateChecklist, Meter, ReasonDialog, StatusPill, lakh } from "./shared";

const fx = (n: number | null | undefined, d = 2) => (n == null ? "—" : n.toFixed(d));
const th = "border-b border-line px-2 py-2 font-medium";
const td = "border-b border-line-soft px-2 py-2";

const SEVERITY = { alert: "negative", warn: "warn", info: "neutral" } as const;
const ORDER_TONE = { approved: "info", filled: "positive", rejected: "negative", cancelled: "neutral", proposed: "neutral" } as const;
const REASON: Record<string, string> = { rule: "Exit rule", stop: "Stop", target: "Target", time: "Time stop", stopped: "Deployment stopped", end: "End" };

export function EventList({ events, empty = "No risk events yet." }: { events: RiskEvent[]; empty?: string }) {
  if (!events.length) return <p className="text-[13px] text-muted">{empty}</p>;
  return (
    <ul className="flex flex-col">
      {events.map((e) => (
        <li key={e.id} className="flex items-start gap-3 border-t border-line-soft py-2 text-[13px] first:border-t-0">
          <Pill tone={SEVERITY[e.severity]} className="mt-px">{e.severity}</Pill>
          <span className="min-w-0 flex-1 text-soft">{e.message}</span>
          <span className="num shrink-0 text-xs text-muted">{e.session_date ? shortDate(e.session_date) : new Date(e.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>
        </li>
      ))}
    </ul>
  );
}

function OrderRow({ o }: { o: Order }) {
  const [open, setOpen] = useState(false);
  const failed = o.checks.filter((c) => c.ok === false).map((c) => c.check);
  return (
    <>
      <tr className="cursor-pointer hover:bg-panel-2" onClick={() => setOpen(!open)} aria-expanded={open}>
        <td className={`${td} num text-muted`}>{shortDate(o.session_date)}</td>
        <td className={`${td} font-medium`}>{o.symbol}</td>
        <td className={`${td} ${o.side === "buy" ? "text-up" : "text-down-soft"}`}>{o.side}</td>
        <td className={td}><Pill tone={ORDER_TONE[o.status]}>{o.status}</Pill></td>
        <td className={`${td} num text-right`}>{o.filled_qty ?? o.qty ?? "—"}{o.max_qty ? <span className="text-amber" title="Size capped by the risk engine"> ↓</span> : null}</td>
        <td className={`${td} num text-right`}>{price(o.fill_price ?? o.intended_price)}</td>
        <td className={`${td} max-w-[340px] truncate text-soft`} title={o.reason ?? ""}>{o.reason}{failed.length ? <span className="text-muted"> · {failed.join(", ")}</span> : null}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7} className="border-b border-line-soft bg-[#0E1115] px-3 py-3">
            <div className="flex flex-wrap gap-x-8 gap-y-3 text-xs">
              <div className="flex min-w-[260px] flex-col gap-1">
                <Label>Checks</Label>
                {o.checks.map((c, i) => (
                  <span key={i} className={c.ok ? "text-soft" : "text-down-soft"}>
                    {c.ok ? "✓" : "✕"} {c.check}
                    {Object.entries(c).filter(([k]) => !["check", "ok", "action", "detail"].includes(k)).map(([k, v]) => <span key={k} className="num text-muted"> · {k} {String(v)}</span>)}
                    {c.action ? <span className="text-amber"> · {c.action}</span> : null}
                    {c.detail ? <span className="text-muted"> · {c.detail}</span> : null}
                  </span>
                ))}
              </div>
              <div className="flex flex-col gap-1">
                <Label>Inputs at the decision</Label>
                {Object.entries(o.inputs ?? {}).map(([k, v]) => <span key={k} className="num text-soft">{k}: {String(v)}</span>)}
              </div>
              {o.note && <div className="flex flex-col gap-1"><Label>At the open</Label><span className="text-soft">{o.note}{o.filled_session ? ` (${shortDate(o.filled_session)})` : ""}</span></div>}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export function DeploymentDetail({ dep, detail, onChanged, onAskAnalyst }: {
  dep: Deployment;
  detail: Detail;
  onChanged: () => void;
  onAskAnalyst: () => void;
}) {
  const [dialog, setDialog] = useState<null | "pause" | "resume" | "stop">(null);
  const [orderFilter, setOrderFilter] = useState<"All" | "Rejected" | "Filled">("All");
  const L = dep.limits ?? DEFAULT_LIMITS;
  const b = dep.baseline;
  const s = useMemo(() => paperStats(detail.trades), [detail.trades]);
  const last = detail.daily[detail.daily.length - 1];
  const equity = last?.equity ?? dep.capital;
  const sectorUse = useMemo(() => {
    const by: Record<string, number> = {};
    for (const p of detail.positions) if (!p.pending_exit) by[p.sector ?? "Unknown"] = (by[p.sector ?? "Unknown"] ?? 0) + (p.market_value ?? 0);
    const top = Object.entries(by).sort((a, c) => c[1] - a[1])[0];
    return top ? { sector: top[0], pct: (top[1] / equity) * 100 } : null;
  }, [detail.positions, equity]);
  const c = cone(dep.capital, b, Math.max(1, detail.daily.length));
  const inCone = last ? last.equity >= c.lo && last.equity <= c.hi : null;
  const orders = detail.orders.filter((o) => orderFilter === "All" || o.status === orderFilter.toLowerCase());

  const act = async (action: "pause" | "resume" | "stop", reason: string) => {
    await setDeploymentStatus(dep.id, action, reason);
    onChanged();
  };

  return (
    <div className="flex flex-col gap-[18px]">
      <section className="card flex flex-col gap-4 px-5 py-[18px]" aria-label="Deployment">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-[20px] font-semibold tracking-[-0.01em]">{dep.name}</h2>
              <StatusPill status={dep.status} />
              {inCone === false && <Pill tone="warn">Outside expected range</Pill>}
            </div>
            <span className="text-xs text-muted">
              {dep.strategy_name} · {lakh(dep.capital)} paper capital · {dep.universe?.length ?? 0} stocks
              {dep.first_session ? ` · first decision ${shortDate(dep.first_session)}` : ""}
              {dep.last_session ? ` · last session ${shortDate(dep.last_session)}` : ""}
            </span>
            {dep.status_reason && <span className="text-[13px] text-soft">{dep.status_reason}</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onAskAnalyst} className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-[10px] border border-line-2 bg-panel-2 px-3.5 text-[13px] text-soft hover:text-fg">
              <SparkIcon size={14} className="text-violet" /> Daily review
            </button>
            {dep.status === "active" && <button type="button" onClick={() => setDialog("pause")} className="h-9 cursor-pointer rounded-[10px] border border-line-2 bg-panel-2 px-3.5 text-[13px] text-soft hover:text-fg">Pause</button>}
            {dep.status === "paused" && <button type="button" onClick={() => setDialog("resume")} className="h-9 cursor-pointer rounded-[10px] border border-[#2E5C4E] bg-[#16302A] px-3.5 text-[13px] text-mint-soft">Resume…</button>}
            {(dep.status === "active" || dep.status === "paused") && <button type="button" onClick={() => setDialog("stop")} className="h-9 cursor-pointer rounded-[10px] border border-[#4A2A1E] bg-[#24150F] px-3.5 text-[13px] text-down-soft">Stop</button>}
          </div>
        </div>

        {dep.gate && dep.status !== "active" && dep.status !== "paused" && dep.status !== "stopped" && (
          <div className="rounded-xl border border-line bg-panel-2 px-4 py-2"><GateChecklist checks={dep.gate.checks} /></div>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Equity", lakh(last?.equity ?? null), last ? pct((last.equity / dep.capital - 1) * 100) + " since start" : "—", changeColor(last ? last.equity - dep.capital : null)],
            ["Day", pct(last?.day_pnl_pct ?? null), last ? lakh(last.day_pnl) : "—", changeColor(last?.day_pnl_pct)],
            ["Drawdown", pct(last?.drawdown_pct ?? null), `kill at −${L.max_drawdown_pct}%`, "text-down-soft"],
            ["Exposure", last?.exposure_pct == null ? "—" : `${last.exposure_pct.toFixed(1)}%`, `${detail.positions.length} open of ${L.max_open_positions}`, ""],
          ].map(([label, v, sub, tone]) => (
            <div key={label} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel-2 px-4 py-3">
              <Label>{label}</Label>
              <span className={`num text-[20px] font-medium ${tone}`}>{v}</span>
              <span className="text-[11px] text-muted">{sub}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-[18px] xl:grid-cols-[1.6fr_1fr]">
        <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Equity versus expectation">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>Equity vs expectation</CardTitle>
            <div className="flex flex-wrap gap-4 text-xs text-muted">
              <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3.5 bg-mint" />Paper</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-0 w-3.5 border-t border-dashed border-[#5F6876]" />5–95% range from the {b?.cone_source === "walk_forward_oos" ? "walk-forward" : "backtest"}</span>
            </div>
          </div>
          <EquityCone daily={detail.daily} capital={dep.capital} baseline={b} />
          <span className="text-[11px] text-muted">Paper fills use the next open with modelled slippage, like the backtest. Real fills will differ; M5's shadow stage measures that gap.</span>
        </section>

        <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Paper versus backtest">
          <CardTitle aside={s.trades < 30 ? "Too few trades to judge yet" : undefined}>Paper vs backtest</CardTitle>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr className="text-xs text-muted"><th className={`${th} text-left`} /><th className={`${th} text-right`}>Paper</th><th className={`${th} text-right`}>Backtest</th></tr></thead>
            <tbody>
              <tr><td className={td}>Trades</td><td className={`${td} num text-right`}>{s.trades}</td><td className={`${td} num text-right text-muted`}>{b?.trades_per_year ? `${b.trades_per_year}/yr` : int(b?.trades)}</td></tr>
              <tr><td className={td}>Win rate</td><td className={`${td} num text-right`}>{s.winRate == null ? "—" : `${s.winRate.toFixed(1)}%`}</td><td className={`${td} num text-right text-muted`}>{b?.win_rate_pct == null ? "—" : `${b.win_rate_pct}%`}</td></tr>
              <tr><td className={td}>Expectancy</td><td className={`${td} num text-right ${changeColor(s.expectancyR)}`}>{fx(s.expectancyR)}R</td><td className={`${td} num text-right text-muted`}>{fx(b?.expectancy_r)}R</td></tr>
              <tr><td className={td}>Failure floor ({b?.expectancy_window ?? 30} trades)</td><td className={`${td} num text-right`}>—</td><td className={`${td} num text-right text-muted`}>{fx(b?.expectancy_floor_r)}R</td></tr>
              <tr><td className={td}>Max drawdown</td><td className={`${td} num text-right`}>{pct(Math.min(0, ...detail.daily.map((d) => d.drawdown_pct ?? 0)), 1)}</td><td className={`${td} num text-right text-muted`}>{pct(b?.max_drawdown_pct, 1)}</td></tr>
              <tr><td className={td}>Avg hold</td><td className={`${td} num text-right`}>{fx(s.avgHold, 1)}d</td><td className={`${td} num text-right text-muted`}>{fx(b?.avg_hold_days, 1)}d</td></tr>
              <tr><td className={td}>Walk-forward</td><td className={`${td} num text-right`}>—</td><td className={`${td} num text-right text-muted`}>{b?.wf_windows ? `${b.wf_passed}/${b.wf_windows}` : "—"}</td></tr>
            </tbody>
          </table>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-[18px] xl:grid-cols-[1fr_1.6fr]">
        <section className="card flex flex-col gap-4 px-5 py-[18px]" aria-label="Risk limits in use">
          <CardTitle aside="Frozen at deployment">Risk dashboard</CardTitle>
          <Meter label="Gross exposure" used={last?.exposure_pct ?? null} limit={L.max_gross_pct} />
          <Meter label={`Largest sector${sectorUse ? ` (${sectorUse.sector})` : ""}`} used={sectorUse?.pct ?? 0} limit={L.max_sector_pct} />
          <Meter label="Open positions" used={detail.positions.length} limit={L.max_open_positions} unit="" />
          <Meter label="Day's loss" used={last?.day_pnl_pct != null ? Math.max(0, -last.day_pnl_pct) : null} limit={L.daily_loss_pct} note="Beyond the limit, no new entries for the next session." />
          <Meter label="Drawdown from peak" used={last?.drawdown_pct != null ? -last.drawdown_pct : null} limit={L.max_drawdown_pct} note="At the limit the deployment pauses; stops and exits keep running." />
          <span className="text-[11px] text-muted">Per trade: risk ≤ {L.risk_per_trade_pct}% · position ≤ {L.max_position_pct}% · order ≤ {L.liquidity_pct}% of 20-day traded value.</span>
        </section>

        <section className="card flex min-w-0 flex-col gap-3 px-2 py-[18px] sm:px-4" aria-label="Positions">
          <div className="px-3"><CardTitle aside={`${detail.positions.length} open`}>Positions</CardTitle></div>
          {detail.positions.length === 0 ? <p className="px-3 text-[13px] text-muted">No open positions.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead><tr className="text-xs text-muted">
                  <th className={`${th} text-left`}>Stock</th><th className={`${th} text-right`}>Qty</th><th className={`${th} text-right`}>Avg</th>
                  <th className={`${th} text-right`}>Last</th><th className={`${th} text-right`}>P&L</th><th className={`${th} text-right`}>To stop</th><th className={`${th} text-right`}>To target</th><th className={`${th} text-left`}>Since</th>
                </tr></thead>
                <tbody>
                  {detail.positions.map((p) => {
                    const dStop = p.stop && p.last_close ? (p.stop / p.last_close - 1) * 100 : null;
                    const dTgt = p.target && p.last_close ? (p.target / p.last_close - 1) * 100 : null;
                    return (
                      <tr key={p.symbol}>
                        <td className={td}><span className="font-medium">{p.symbol}</span>{p.pending_exit && <Pill tone="warn" className="ml-2">exit at open</Pill>}<div className="text-[11px] text-muted">{p.sector}</div></td>
                        <td className={`${td} num text-right`}>{int(p.qty)}</td>
                        <td className={`${td} num text-right`}>{price(p.avg_price)}</td>
                        <td className={`${td} num text-right`}>{price(p.last_close)}</td>
                        <td className={`${td} num text-right ${changeColor(p.unrealised_pnl)}`}>{lakh(p.unrealised_pnl)}</td>
                        <td className={`${td} num text-right text-down-soft`}>{dStop == null ? "—" : pct(dStop, 1)}</td>
                        <td className={`${td} num text-right text-up`}>{dTgt == null ? "—" : pct(dTgt, 1)}</td>
                        <td className={`${td} num text-muted`}>{shortDate(p.opened_on)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <section className="card flex min-w-0 flex-col gap-3 px-2 py-[18px] sm:px-4" aria-label="Order blotter">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3">
          <CardTitle>Order blotter</CardTitle>
          <div className="flex items-center gap-3">
            <span className="hidden text-xs text-muted sm:inline">Click a row for the risk checks and inputs</span>
            <Segmented label="Filter orders" options={["All", "Rejected", "Filled"] as const} value={orderFilter} onChange={setOrderFilter} />
          </div>
        </div>
        {orders.length === 0 ? <p className="px-3 text-[13px] text-muted">No orders yet. Orders are decided at each session's close and fill at the next open.</p> : (
          <div className="max-h-[520px] overflow-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead className="sticky top-0 bg-panel"><tr className="text-left text-xs text-muted">
                <th className={th}>Decided</th><th className={th}>Stock</th><th className={th}>Side</th><th className={th}>Status</th>
                <th className={`${th} text-right`}>Qty</th><th className={`${th} text-right`}>Price</th><th className={th}>Risk decision</th>
              </tr></thead>
              <tbody>{orders.map((o) => <Fragment key={o.id}><OrderRow o={o} /></Fragment>)}</tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-[18px] xl:grid-cols-[1.6fr_1fr]">
        <section className="card flex min-w-0 flex-col gap-3 px-2 py-[18px] sm:px-4" aria-label="Closed trades">
          <div className="px-3"><CardTitle aside={s.trades ? `Net ${lakh(s.netPnl)}` : undefined}>Closed trades</CardTitle></div>
          {detail.trades.length === 0 ? <p className="px-3 text-[13px] text-muted">No closed trades yet.</p> : (
            <div className="max-h-[420px] overflow-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead className="sticky top-0 bg-panel"><tr className="text-xs text-muted">
                  <th className={`${th} text-left`}>Stock</th><th className={`${th} text-left`}>In → out</th><th className={`${th} text-right`}>Qty</th>
                  <th className={`${th} text-right`}>P&L</th><th className={`${th} text-right`}>R</th><th className={`${th} text-left`}>Exit</th>
                </tr></thead>
                <tbody>
                  {detail.trades.map((tr) => (
                    <tr key={tr.id}>
                      <td className={`${td} font-medium`}>{tr.symbol}</td>
                      <td className={`${td} num text-muted`}>{shortDate(tr.entry_date)} → {shortDate(tr.exit_date)}</td>
                      <td className={`${td} num text-right`}>{int(tr.qty)}</td>
                      <td className={`${td} num text-right ${changeColor(tr.pnl)}`}>{pct(tr.pnl_pct)}</td>
                      <td className={`${td} num text-right ${changeColor(tr.r)}`}>{fx(tr.r)}</td>
                      <td className={`${td} text-soft`}>{REASON[tr.reason] ?? tr.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="card flex flex-col gap-2 px-5 py-[18px]" aria-label="Risk events">
          <CardTitle aside="Append-only">Risk log</CardTitle>
          <div className="max-h-[420px] overflow-auto"><EventList events={detail.events} /></div>
        </section>
      </div>

      {dialog === "pause" && (
        <ReasonDialog title={`Pause ${dep.name}?`} tone="neutral" confirmLabel="Pause"
          body="No new entries from the next cycle. Stops, targets and exit rules on open positions keep running."
          onConfirm={(r) => act("pause", r)} onClose={() => setDialog(null)} />
      )}
      {dialog === "resume" && (
        <ReasonDialog title={`Resume ${dep.name}?`} tone="neutral" confirmLabel="Resume new entries"
          body={<>{dep.status_reason && <p className="mb-2 text-amber">Paused because: {dep.status_reason}</p>}New entries will be allowed again from the next cycle.</>}
          secondStep="Second confirmation: the risk engine paused or you paused this deployment for a reason. Resuming lets it open new positions at the next open. Continue?"
          onConfirm={(r) => act("resume", r)} onClose={() => setDialog(null)} />
      )}
      {dialog === "stop" && (
        <ReasonDialog title={`Stop ${dep.name}?`} confirmLabel="Stop deployment"
          body="All open positions are closed at the next open and the deployment ends. This can't be undone; deploy the run again to restart."
          onConfirm={(r) => act("stop", r)} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
