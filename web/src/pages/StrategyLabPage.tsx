import { useCallback, useEffect, useMemo, useState } from "react";
import { AnalystPanel, type AnalystContext } from "../components/AnalystPanel";
import { DeployPanel } from "../components/portfolio/DeployPanel";
import { Results } from "../components/strategy/Results";
import { RuleBuilder } from "../components/strategy/RuleBuilder";
import { CardTitle, ErrorNote, Label, Pill, SparkIcon } from "../components/ui";
import {
  deleteRun, deleteStrategy, enqueueRun, getRun, listRuns, listStrategies, runContext, saveStrategy,
  type Run, type RunSummary, type SavedStrategy,
} from "../lib/backtests";
import { changeColor, pct } from "../lib/format";
import {
  DEFAULT_SETTINGS, TEMPLATES, clone, describeCondition, numericParams,
  type RunSettings, type StrategyDefinition,
} from "../lib/strategy";
import { isDemo } from "../lib/supabase";

const field =
  "h-10 w-full rounded-[10px] border border-line-2 bg-panel-2 px-3 text-[13px] text-fg outline-none focus:border-[#2E5C4E]";

function timeAgo(iso: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function GridEditor({ def, settings, onChange }: { def: StrategyDefinition; settings: RunSettings; onChange: (s: RunSettings) => void }) {
  const params = useMemo(() => numericParams(def), [def]);
  const grid = settings.walk_forward.grid ?? {};
  const entries = Object.entries(grid);
  const combos = entries.reduce((n, [, v]) => n * Math.max(1, v.length), 1);
  const setGrid = (g: Record<string, number[]>) =>
    onChange({ ...settings, walk_forward: { ...settings.walk_forward, grid: Object.keys(g).length ? g : null } });

  return (
    <div className="flex flex-col gap-2">
      {entries.map(([path, vals]) => {
        const p = params.find((x) => x.path === path);
        return (
          <div key={path} className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line bg-panel-2 p-2">
            <span className="min-w-0 flex-1 truncate text-xs text-soft" title={p?.label ?? path}>{p?.label ?? path}</span>
            <input
              aria-label={`Values for ${p?.label ?? path}`}
              defaultValue={vals.join(", ")}
              onBlur={(e) => {
                const v = e.target.value.split(",").map((s) => Number(s.trim())).filter((x) => Number.isFinite(x)).slice(0, 5);
                setGrid({ ...grid, [path]: v.length ? v : vals });
              }}
              className="num h-8 w-[140px] rounded-lg border border-line-2 bg-[#0E1115] px-2 text-xs text-fg outline-none"
            />
            <button type="button" aria-label="Remove parameter" onClick={() => { const g = { ...grid }; delete g[path]; setGrid(g); }} className="cursor-pointer px-1 text-xs text-muted hover:text-down-soft">✕</button>
          </div>
        );
      })}
      {entries.length < 3 && (
        <select
          aria-label="Add a parameter to optimise"
          value=""
          onChange={(e) => {
            const p = params.find((x) => x.path === e.target.value);
            if (!p) return;
            const step = Number.isInteger(p.value) ? Math.max(1, Math.round(p.value * 0.15)) : +(p.value * 0.25).toFixed(2);
            setGrid({ ...grid, [p.path]: [+(p.value - step).toFixed(2), p.value, +(p.value + step).toFixed(2)] });
          }}
          className={field}
        >
          <option value="">+ Optimise a parameter on each train window…</option>
          {params.filter((p) => !(p.path in grid)).map((p) => <option key={p.path} value={p.path}>{p.label} (now {p.value})</option>)}
        </select>
      )}
      {entries.length > 0 && (
        <span className={`text-[11px] ${combos > 27 ? "text-down-soft" : "text-muted"}`}>
          {combos} combinations{combos > 27 ? " — the limit is 27" : ""}. Each window picks the best on its train years, then tests it.
        </span>
      )}
    </div>
  );
}

function RunStatus({ run }: { run: Run }) {
  const waiting = (Date.now() - Date.parse(run.created_at)) / 1000;
  if (run.status === "failed") return <ErrorNote message={run.error ?? "The run failed."} />;
  return (
    <div className="card flex flex-col gap-2 px-5 py-6" role="status">
      <div className="flex items-center gap-3">
        <span className="size-2.5 animate-pulse rounded-full bg-mint" />
        <span className="font-medium">{run.status === "queued" ? "Queued…" : "Running backtest and walk-forward…"}</span>
      </div>
      {run.status === "queued" && waiting > 8 && (
        <p className="text-[13px] text-muted">
          No worker has picked this up yet. Start it in a terminal:{" "}
          <code className="num rounded bg-panel-3 px-1.5 py-0.5 text-xs text-soft">cd worker && .venv/bin/python -m veyrith_worker.backtest_worker</code>
        </p>
      )}
    </div>
  );
}

export function StrategyLabPage() {
  const [strategies, setStrategies] = useState<SavedStrategy[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [current, setCurrent] = useState<{ id: string | null; def: StrategyDefinition }>({ id: null, def: clone(TEMPLATES.trend_pullback) });
  const [dirty, setDirty] = useState(true);
  const [settings, setSettings] = useState<RunSettings>(clone(DEFAULT_SETTINGS));
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAnalyst, setShowAnalyst] = useState(false);
  const [showDeploy, setShowDeploy] = useState(false);
  const [critiqueAsked, setCritiqueAsked] = useState<Set<string>>(new Set());

  const refresh = useCallback(async () => {
    try {
      const [s, r] = await Promise.all([listStrategies(), listRuns()]);
      setStrategies(s);
      setRuns(r);
      return r;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return [];
    }
  }, []);

  // Initial load: open the most recent finished run, if any.
  useEffect(() => {
    if (isDemo) return;
    void refresh().then(async (r) => {
      const latest = r.find((x) => x.status === "done");
      if (latest) {
        const full = await getRun(latest.id);
        setRun(full);
        setCurrent({ id: full.strategy_id, def: full.definition });
        setSettings({ ...clone(DEFAULT_SETTINGS), ...full.settings });
        setDirty(false);
      }
    });
  }, [refresh]);

  // Poll an in-flight run until it finishes.
  useEffect(() => {
    if (!run || (run.status !== "queued" && run.status !== "running")) return;
    const id = setInterval(async () => {
      const r = await getRun(run.id).catch(() => null);
      if (r && r.status !== run.status) {
        setRun(r);
        if (r.status === "done" || r.status === "failed") void refresh();
      }
    }, 1500);
    return () => clearInterval(id);
  }, [run, refresh]);

  const update = (def: StrategyDefinition) => {
    setCurrent((c) => ({ ...c, def }));
    setDirty(true);
  };

  const loadTemplate = (key: string) => {
    setCurrent({ id: null, def: clone(TEMPLATES[key]) });
    setSettings((s) => ({ ...s, walk_forward: { ...s.walk_forward, grid: null } }));
    setDirty(true);
  };

  const loadSaved = (s: SavedStrategy) => {
    setCurrent({ id: s.id, def: clone(s.definition) });
    setSettings((st) => ({ ...st, walk_forward: { ...st.walk_forward, grid: null } }));
    setDirty(false);
  };

  async function save(): Promise<string | null> {
    setBusy(true);
    setError(null);
    try {
      const s = await saveStrategy(current.def, current.id);
      setCurrent({ id: s.id, def: s.definition });
      setDirty(false);
      await refresh();
      return s.id;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function runBacktest() {
    setError(null);
    const id = dirty || !current.id ? await save() : current.id;
    if (!id) return;
    try {
      const r = await enqueueRun(current.def, settings, id);
      setRun(r);
      setShowAnalyst(false);
      setShowDeploy(false);
      void refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function openRun(id: string) {
    const r = await getRun(id);
    setRun(r);
    setCurrent({ id: r.strategy_id, def: r.definition });
    setSettings({ ...clone(DEFAULT_SETTINGS), ...r.settings });
    setDirty(false);
    setShowAnalyst(false);
    setShowDeploy(false);
  }

  const analystContext: AnalystContext | undefined = useMemo(() => {
    if (!run?.results) return undefined;
    return {
      heading: `Backtest context — computed by Veyrith's engine, run ${run.id.slice(0, 8)}`,
      payload: runContext(run),
      pills: [run.strategy_name, "Backtest results", "Walk-forward"],
      suggestions: [
        "Critique this backtest: what could make these results misleading?",
        "Is the edge robust, or concentrated in a few years or trades?",
        "How sensitive is this to costs and slippage?",
        "What should I test next to improve or falsify this strategy?",
      ],
    };
  }, [run]);

  if (isDemo) {
    return (
      <div className="card max-w-2xl p-6 text-[13px] text-soft">
        Strategy Lab needs Supabase. Set <code className="num">VITE_SUPABASE_URL</code> and{" "}
        <code className="num">VITE_SUPABASE_ANON_KEY</code> in <code className="num">web/.env</code>.
      </div>
    );
  }

  const def = current.def;
  const wf = settings.walk_forward;
  const comboCount = Object.values(wf.grid ?? {}).reduce((n, v) => n * Math.max(1, v.length), 1);

  return (
    <>
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Label>Strategy Lab / {current.id ? "My strategies" : "New strategy"}</Label>
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="sr-only" htmlFor="strategy-name">Strategy name</label>
            <input
              id="strategy-name"
              value={def.name}
              onChange={(e) => update({ ...def, name: e.target.value })}
              className="min-w-0 max-w-[520px] flex-1 rounded-lg bg-transparent px-1 text-[26px] font-semibold tracking-[-0.02em] outline-none hover:bg-panel focus:bg-panel"
            />
            {dirty && <Pill tone="warn">Unsaved</Pill>}
            {run?.results?.walk_forward && !dirty && (
              <Pill tone={run.results.walk_forward.summary.passed / Math.max(1, run.results.walk_forward.summary.windows) >= 0.6 ? "positive" : "negative"}>
                Walk-forward {run.results.walk_forward.summary.passed} / {run.results.walk_forward.summary.windows} passed
              </Pill>
            )}
          </div>
          <label className="sr-only" htmlFor="strategy-desc">Description</label>
          <input
            id="strategy-desc"
            value={def.description ?? ""}
            placeholder="Describe the idea in one line"
            onChange={(e) => update({ ...def, description: e.target.value })}
            className="max-w-[720px] rounded-lg bg-transparent px-1 text-[13px] text-muted outline-none placeholder:text-[#5F6876] hover:bg-panel focus:bg-panel"
          />
        </div>
        <div className="flex flex-wrap gap-2.5">
          <select aria-label="New from template" value="" onChange={(e) => e.target.value && loadTemplate(e.target.value)} className="h-10 cursor-pointer rounded-[11px] border border-line-2 bg-panel-2 px-3 text-[13px] text-soft">
            <option value="">New from template…</option>
            {Object.entries(TEMPLATES).map(([k, t]) => <option key={k} value={k}>{t.name}</option>)}
          </select>
          {run?.results && (
            <button type="button" onClick={() => { setShowAnalyst(true); setCritiqueAsked((s) => new Set(s).add(run.id)); }} className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-[11px] border border-line-2 bg-panel-2 px-4 text-[13px] text-soft hover:text-fg">
              <SparkIcon size={14} className="text-violet" /> Ask analyst to critique
            </button>
          )}
          {run?.status === "done" && run.results && !dirty && (
            <button type="button" onClick={() => setShowDeploy(true)} className="h-10 cursor-pointer rounded-[11px] border border-[#2E5C4E] bg-[#16302A] px-4 text-[13px] font-medium text-mint-soft">
              Deploy to paper…
            </button>
          )}
          <button type="button" disabled={busy || !dirty} onClick={() => void save()} className="h-10 cursor-pointer rounded-[11px] border border-line-2 bg-panel-2 px-4 text-[13px] text-soft hover:text-fg disabled:cursor-default disabled:opacity-40">
            Save
          </button>
          <button
            type="button"
            disabled={busy || comboCount > 27 || run?.status === "queued" || run?.status === "running"}
            onClick={() => void runBacktest()}
            className="h-10 cursor-pointer rounded-[11px] bg-fg px-[18px] text-[13px] font-semibold text-bg disabled:cursor-default disabled:opacity-50"
          >
            Run backtest
          </button>
        </div>
      </div>

      {error && <ErrorNote message={error} />}

      <div className="flex flex-wrap items-start gap-[18px]">
        {/* Left: strategy definition + settings */}
        <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-[18px] xl:max-w-[560px]">
          <section className="card flex flex-col gap-5 px-5 py-[18px]" aria-label="Rules">
            <CardTitle aside="Signals at close · fills next open">Rules</CardTitle>
            <RuleBuilder def={def} onChange={update} />
          </section>

          <section className="card flex flex-col gap-4 px-5 py-[18px]" aria-label="Test settings">
            <CardTitle aside="Nifty 50 · daily">Test settings</CardTitle>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5"><Label>Start</Label>
                <input type="date" value={settings.start} min="2015-01-01" onChange={(e) => setSettings({ ...settings, start: e.target.value })} className={field} /></label>
              <label className="flex flex-col gap-1.5"><Label>End (blank = latest)</Label>
                <input type="date" value={settings.end ?? ""} onChange={(e) => setSettings({ ...settings, end: e.target.value || null })} className={field} /></label>
              <label className="flex flex-col gap-1.5"><Label>Capital (₹)</Label>
                <input type="number" min={10000} step={100000} value={settings.capital} onChange={(e) => setSettings({ ...settings, capital: Number(e.target.value) || 1_000_000 })} className={`${field} num`} /></label>
              <label className="flex flex-col gap-1.5"><Label>Slippage (bps per side)</Label>
                <input type="number" min={0} max={100} step={1} value={settings.costs.slippage_bps} onChange={(e) => setSettings({ ...settings, costs: { ...settings.costs, slippage_bps: Number(e.target.value) } })} className={`${field} num`} /></label>
              <label className="flex flex-col gap-1.5"><Label>Brokerage (% per order)</Label>
                <input type="number" min={0} max={1} step={0.01} value={settings.costs.brokerage_pct} onChange={(e) => setSettings({ ...settings, costs: { ...settings.costs, brokerage_pct: Number(e.target.value) } })} className={`${field} num`} /></label>
              <label className="flex flex-col gap-1.5"><Label>Brokerage cap (₹ per order)</Label>
                <input type="number" min={0} max={1000} step={1} value={settings.costs.brokerage_cap} onChange={(e) => setSettings({ ...settings, costs: { ...settings.costs, brokerage_cap: Number(e.target.value) } })} className={`${field} num`} /></label>
            </div>
            <p className="text-[11px] text-muted">STT 0.1% both sides, stamp duty 0.015% on buys, NSE + SEBI charges, GST and ₹15.93 DP charge per sell are always applied.</p>
            <div className="flex flex-col gap-3 border-t border-line-soft pt-4">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-soft">
                <input type="checkbox" className="size-4 accent-[#7CF0C8]" checked={wf.enabled} onChange={(e) => setSettings({ ...settings, walk_forward: { ...wf, enabled: e.target.checked } })} />
                Walk-forward validation
              </label>
              {wf.enabled && (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    Train
                    <select aria-label="Train years" value={wf.train_years} onChange={(e) => setSettings({ ...settings, walk_forward: { ...wf, train_years: Number(e.target.value) } })} className="h-8 rounded-lg border border-line-2 bg-panel-2 px-2 text-xs text-fg">
                      {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} years</option>)}
                    </select>
                    then test
                    <select aria-label="Test years" value={wf.test_years} onChange={(e) => setSettings({ ...settings, walk_forward: { ...wf, test_years: Number(e.target.value) } })} className="h-8 rounded-lg border border-line-2 bg-panel-2 px-2 text-xs text-fg">
                      {[1, 2].map((n) => <option key={n} value={n}>{n} year{n > 1 ? "s" : ""}</option>)}
                    </select>
                    rolling forward
                  </div>
                  <GridEditor def={def} settings={settings} onChange={setSettings} />
                </>
              )}
            </div>
          </section>

          <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="My strategies">
            <CardTitle aside={`${strategies.length} saved`}>My strategies</CardTitle>
            {strategies.length === 0 && <p className="text-[13px] text-muted">Saved strategies appear here. Running a backtest saves automatically.</p>}
            <div className="flex flex-col">
              {strategies.map((s) => (
                <div key={s.id} className={`group flex items-center gap-2 rounded-lg border-t border-line-soft px-2 py-2 ${s.id === current.id ? "bg-panel-2" : "hover:bg-panel-2"}`}>
                  <button type="button" onClick={() => loadSaved(s)} className="flex min-w-0 flex-1 cursor-pointer flex-col text-left">
                    <span className="truncate font-medium">{s.name}</span>
                    <span className="truncate text-xs text-muted">{s.definition.entry.all.map(describeCondition).join(" · ")}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${s.name}`}
                    onClick={async () => {
                      if (!confirm(`Delete "${s.name}"? Its past runs are kept.`)) return;
                      await deleteStrategy(s.id);
                      if (current.id === s.id) setCurrent((c) => ({ ...c, id: null }));
                      void refresh();
                    }}
                    className="cursor-pointer rounded px-2 text-xs text-muted opacity-0 hover:text-down-soft focus:opacity-100 group-hover:opacity-100"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Right: results */}
        <div className="flex min-w-0 flex-[999_1_600px] flex-col gap-[18px]">
          {!run && (
            <div className="card flex flex-col items-start gap-2 px-6 py-10">
              <span className="text-[15px] font-semibold">No results yet</span>
              <p className="max-w-lg text-[13px] text-muted">
                Pick a template or edit the rules, then run a backtest. Results include costs, a NIFTY 50 comparison and walk-forward validation.
              </p>
            </div>
          )}
          {run && run.status !== "done" && <RunStatus run={run} />}
          {run?.status === "done" && run.results && (
            <>
              {showDeploy && (
                <DeployPanel key={run.id} run={run} critiqueAsked={critiqueAsked.has(run.id)} onRunChanged={setRun} onClose={() => setShowDeploy(false)} />
              )}
              {showAnalyst && analystContext && (
                <AnalystPanel key={run.id} context={analystContext} className="max-h-[640px]" />
              )}
              <Results r={run.results} />
            </>
          )}

          <section className="card flex flex-col gap-2 px-5 py-[18px]" aria-label="Run history">
            <CardTitle aside="Last 30">Run history</CardTitle>
            {runs.length === 0 && <p className="text-[13px] text-muted">Runs you start appear here.</p>}
            <div className="flex flex-col">
              {runs.map((r) => (
                <div key={r.id} className={`group flex items-center gap-3 rounded-lg border-t border-line-soft px-2 py-2 text-[13px] ${r.id === run?.id ? "bg-panel-2" : "hover:bg-panel-2"}`}>
                  <button type="button" onClick={() => void openRun(r.id)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left">
                    <span className="min-w-0 flex-1 truncate font-medium">{r.strategy_name}</span>
                    {r.status === "done" ? (
                      <>
                        <span className={`num w-[70px] text-right ${changeColor(r.cagr)}`}>{pct(r.cagr)}</span>
                        <span className="num w-[58px] text-right text-soft">{r.sharpe == null ? "—" : Number(r.sharpe).toFixed(2)}</span>
                      </>
                    ) : (
                      <Pill tone={r.status === "failed" ? "negative" : "info"}>{r.status}</Pill>
                    )}
                    <span className="w-[64px] text-right text-xs text-muted">{timeAgo(r.created_at)}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="Delete run"
                    onClick={async () => { await deleteRun(r.id); if (run?.id === r.id) setRun(null); void refresh(); }}
                    className="cursor-pointer rounded px-1 text-xs text-muted opacity-0 hover:text-down-soft focus:opacity-100 group-hover:opacity-100"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
