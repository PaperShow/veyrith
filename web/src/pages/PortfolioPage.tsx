import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AnalystPanel, type AnalystContext } from "../components/AnalystPanel";
import { DeploymentDetail, EventList } from "../components/portfolio/DeploymentDetail";
import { RiskProfiles } from "../components/portfolio/RiskProfiles";
import { ReasonDialog, StatusPill, lakh } from "../components/portfolio/shared";
import { CardTitle, ErrorNote, Label, Pill, Skeleton } from "../components/ui";
import { changeColor, pct, shortDate } from "../lib/format";
import {
  getDetail, getSystemState, latestSummary, listDeployments, listProfiles, paperStats, recentEvents, setKillSwitch,
  type Deployment, type DeploymentDetail as Detail, type RiskEvent, type RiskProfileRow, type Summary, type SystemState,
} from "../lib/portfolio";
import { isDemo } from "../lib/supabase";

interface Overview {
  deployments: Deployment[];
  profiles: RiskProfileRow[];
  halt: SystemState | null;
  summary: Summary | null;
  events: RiskEvent[];
}

function reviewContext(dep: Deployment, d: Detail): AnalystContext {
  const lastSession = d.daily[d.daily.length - 1]?.session_date;
  const payload = {
    note: "Paper trading only (no real money). Computed by Veyrith's worker; risk decisions are from the deterministic risk engine.",
    deployment: { name: dep.name, strategy: dep.strategy_name, status: dep.status, status_reason: dep.status_reason, capital: dep.capital,
      first_session: dep.first_session, last_session: dep.last_session, risk_limits: dep.limits },
    backtest_baseline: dep.baseline,
    paper_stats: paperStats(d.trades),
    last_sessions: d.daily.slice(-10),
    latest_session_orders: d.orders.filter((o) => o.session_date === lastSession || o.filled_session === lastSession)
      .map(({ symbol, side, status, qty, max_qty, reason, fill_price, note, checks }) => ({ symbol, side, status, qty, max_qty, reason, fill_price, note,
        failed_checks: checks.filter((c) => !c.ok).map((c) => c.check) })),
    positions: d.positions,
    recent_trades: d.trades.slice(0, 15),
    recent_risk_events: d.events.slice(0, 20).map(({ session_date, kind, severity, message }) => ({ session_date, kind, severity, message })),
  };
  return {
    heading: `Paper trading context — ${dep.name}, as of ${dep.last_session ?? "not started"}`,
    payload: JSON.stringify(payload),
    pills: [dep.name, "Paper portfolio", "Orders & risk log"],
    suggestions: [
      "Give me today's daily review of this deployment",
      "Why were orders rejected recently, and which limits bind most?",
      "How does paper trading compare with the backtest so far? Is the sample big enough to judge?",
      "Which open positions are closest to their stops?",
    ],
  };
}

export function PortfolioPage() {
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [killDialog, setKillDialog] = useState(false);
  const [showAnalyst, setShowAnalyst] = useState(false);

  const load = useCallback(async () => {
    try {
      const [deployments, profiles, halt, summary, events] = await Promise.all([
        listDeployments(), listProfiles(), getSystemState(), latestSummary(), recentEvents(30),
      ]);
      setOv({ deployments, profiles, halt, summary, events });
      setError(null);
      setSelected((s) => s ?? deployments.find((d) => d.status === "active" || d.status === "paused")?.id ?? deployments[0]?.id ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (isDemo) return;
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!selected) return setDetail(null);
    let live = true;
    getDetail(selected).then((d) => live && setDetail(d), (e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [selected, ov]);

  const dep = ov?.deployments.find((d) => d.id === selected) ?? null;
  const running = useMemo(() => (ov?.deployments ?? []).filter((d) => d.status === "active" || d.status === "paused"), [ov]);
  const totals = useMemo(() => {
    const eq = running.reduce((a, d) => a + (d.equity ?? d.capital), 0);
    const cap = running.reduce((a, d) => a + d.capital, 0);
    const day = running.reduce((a, d) => a + (d.day_pnl ?? 0), 0);
    return { eq, cap, day, open: running.reduce((a, d) => a + (d.open_positions ?? 0), 0) };
  }, [running]);
  const halted = !!ov?.halt?.halted;
  const alerts7 = (ov?.events ?? []).filter((e) => e.severity === "alert" && Date.now() - Date.parse(e.created_at) < 7 * 86_400_000);

  if (isDemo) {
    return (
      <div className="card max-w-2xl p-6 text-[13px] text-soft">
        Paper trading needs Supabase. Set <code className="num">VITE_SUPABASE_URL</code> and <code className="num">VITE_SUPABASE_ANON_KEY</code> in <code className="num">web/.env</code>.
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Label>Portfolio / Paper trading</Label>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Portfolio</h1>
            <Pill tone="info">Paper · no real money</Pill>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setKillDialog(true)}
          disabled={!ov}
          aria-pressed={halted}
          className={`inline-flex h-11 cursor-pointer items-center gap-2.5 rounded-[12px] px-5 text-[13px] font-semibold disabled:opacity-40 ${
            halted ? "border border-[#2E5C4E] bg-[#16302A] text-mint-soft" : "bg-[#E0764C] text-[#1A0D07] hover:bg-[#EB8459]"
          }`}
        >
          <span className={`size-2.5 rounded-full ${halted ? "bg-mint" : "bg-[#1A0D07]"}`} />
          {halted ? "Release kill switch…" : "Kill switch"}
        </button>
      </div>

      {error && <ErrorNote message={error} />}

      {halted && (
        <div className="card flex flex-wrap items-center gap-3 border-[#5A2E1E] bg-[#1E120D] px-5 py-3.5 text-[13px]" role="alert">
          <span className="font-semibold text-down">Kill switch is ON</span>
          <span className="text-soft">No new entries in any of your deployments. Stops and exits on open positions keep running.</span>
          <span className="text-muted">{ov?.halt?.reason} · {ov?.halt && new Date(ov.halt.set_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
        </div>
      )}

      {!ov ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[92px]" />)}</div>
      ) : (
        <>
          <section aria-label="Totals" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ["Paper equity", lakh(totals.eq), totals.cap ? `${pct((totals.eq / totals.cap - 1) * 100)} on ${lakh(totals.cap)}` : "No running deployments", changeColor(totals.eq - totals.cap)],
              ["Last session P&L", lakh(totals.day), running[0]?.as_of ? shortDate(running[0].as_of) : "—", changeColor(totals.day)],
              ["Open positions", String(totals.open), `${running.length} running deployment${running.length === 1 ? "" : "s"}`, ""],
              ["Alerts (7 days)", String(alerts7.length), alerts7[0]?.message.slice(0, 60) ?? "None", alerts7.length ? "text-down" : ""],
            ].map(([label, v, sub, tone]) => (
              <div key={label} className="card flex min-w-0 flex-col gap-2 px-[18px] py-4">
                <Label>{label}</Label>
                <span className={`num text-[22px] font-medium ${tone}`}>{v}</span>
                <span className="truncate text-[11px] text-muted" title={sub}>{sub}</span>
              </div>
            ))}
          </section>

          <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-[1.2fr_1fr]">
            <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Deployments">
              <CardTitle aside={`${ov.deployments.length} total`}>Deployments</CardTitle>
              {ov.deployments.length === 0 ? (
                <p className="text-[13px] text-muted">
                  No deployments yet. Open a validated run in <Link to="/strategy-lab" className="text-mint underline">Strategy Lab</Link> and choose "Deploy to paper".
                  It must pass the promotion gate: walk-forward ≥ 60%, ≥ 100 trades (≥ 30 out of sample), profitable at double slippage, critique reviewed, and a risk profile.
                </p>
              ) : (
                <div className="flex flex-col">
                  {ov.deployments.map((d) => (
                    <button key={d.id} type="button" onClick={() => { setSelected(d.id); setShowAnalyst(false); }} aria-current={d.id === selected}
                      className={`flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border-t border-line-soft px-2 py-2.5 text-left text-[13px] first:border-t-0 ${d.id === selected ? "bg-panel-2" : "hover:bg-panel-2"}`}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{d.name}</span>
                        <span className="block truncate text-xs text-muted">{d.status_reason ?? d.strategy_name ?? ""}</span>
                      </span>
                      <StatusPill status={d.status} />
                      <span className="num w-[92px] text-right">{d.equity == null ? "—" : lakh(d.equity)}</span>
                      <span className={`num w-[64px] text-right ${changeColor(d.day_pnl_pct)}`}>{pct(d.day_pnl_pct)}</span>
                      <span className="num w-[64px] text-right text-down-soft">{d.drawdown_pct == null ? "—" : pct(d.drawdown_pct, 1)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Daily summary and risk events">
              <CardTitle aside={ov.summary ? shortDate(ov.summary.session_date) : undefined}>Daily summary</CardTitle>
              {ov.summary ? (
                <ul className="flex flex-col gap-1.5 text-[13px] text-soft">{ov.summary.summary.split("\n").map((l) => <li key={l}>{l}</li>)}</ul>
              ) : (
                <p className="text-[13px] text-muted">Written after each daily cycle (after the EOD data is in, about 17:00 IST).</p>
              )}
              <div className="border-t border-line-soft pt-3">
                <Label>Recent risk events</Label>
                <div className="mt-1 max-h-[220px] overflow-auto"><EventList events={ov.events.filter((e) => e.kind !== "order_rejected").slice(0, 12)} /></div>
              </div>
            </section>
          </div>

          {dep && detail && showAnalyst && (
            <AnalystPanel key={dep.id + (dep.last_session ?? "")} context={reviewContext(dep, detail)} className="max-h-[620px]" />
          )}
          {dep && detail && (
            <DeploymentDetail dep={dep} detail={detail} onChanged={() => void load()} onAskAnalyst={() => setShowAnalyst(true)} />
          )}

          <RiskProfiles profiles={ov.profiles} onChanged={() => void load()} />
        </>
      )}

      {killDialog && (
        halted ? (
          <ReasonDialog title="Release the kill switch?" tone="neutral" confirmLabel="Release"
            body={<>Active deployments may open new positions again from the next cycle. It was switched on because: <span className="text-fg">{ov?.halt?.reason}</span></>}
            secondStep="Second confirmation: releasing the kill switch allows new entries in every active deployment at the next open. Continue?"
            onConfirm={async (r) => { await setKillSwitch(false, r); await load(); }} onClose={() => setKillDialog(false)} />
        ) : (
          <ReasonDialog title="Switch the kill switch ON?" confirmLabel="Halt new entries"
            body="Every one of your deployments stops opening new positions from the next cycle. Stops, targets and exit rules on open positions keep running (decision §9.2 in the M4 spec)."
            onConfirm={async (r) => { await setKillSwitch(true, r); await load(); }} onClose={() => setKillDialog(false)} />
        )
      )}
    </>
  );
}
