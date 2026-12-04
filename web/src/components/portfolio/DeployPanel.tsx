import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { Run } from "../../lib/backtests";
import {
  DEFAULT_LIMITS, gatePreview, listProfiles, markCritiqueReviewed, requestDeployment, saveProfile,
  type RiskProfileRow,
} from "../../lib/portfolio";
import { CardTitle } from "../ui";
import { GateChecklist } from "./shared";

const field = "h-10 w-full rounded-[10px] border border-line-2 bg-panel-2 px-3 text-[13px] text-fg outline-none focus:border-[#2E5C4E]";

/** Strategy Lab → Deploy to paper: the promotion gate, then a request the worker checks again. */
export function DeployPanel({ run, critiqueAsked, onRunChanged, onClose }: {
  run: Run;
  critiqueAsked: boolean;
  onRunChanged: (r: Run) => void;
  onClose: () => void;
}) {
  const [profiles, setProfiles] = useState<RiskProfileRow[]>([]);
  const [profileId, setProfileId] = useState<string>("");
  const [name, setName] = useState(`${run.strategy_name} · paper`);
  const [capital, setCapital] = useState<number>(run.settings.capital ?? 1_000_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    listProfiles().then((p) => {
      setProfiles(p);
      if (p[0]) setProfileId(p[0].id);
    }, (e) => setError(e.message));
  }, []);

  const profile = profiles.find((p) => p.id === profileId) ?? null;
  const checks = useMemo(() => gatePreview(run, profile), [run, profile]);
  const ready = checks.every((c) => c.ok);

  const toggleReviewed = async () => {
    setError(null);
    try {
      const at = await markCritiqueReviewed(run.id, !run.critique_reviewed_at);
      onRunChanged({ ...run, critique_reviewed_at: at });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const createDefault = async () => {
    try {
      const p = await saveProfile("Default", DEFAULT_LIMITS);
      setProfiles([...profiles, p]);
      setProfileId(p.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestDeployment(run.id, name, capital, profileId);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <section className="card flex flex-col gap-2 border-[#2E5C4E] px-5 py-[18px]" role="status">
        <CardTitle>Deployment requested</CardTitle>
        <p className="text-[13px] text-soft">
          The worker re-checks the gate, runs the double-slippage stress test and, if everything passes, freezes the rules and limits.
          The first decision uses the first session close after that. Follow it on the <Link to="/portfolio" className="text-mint underline">Portfolio</Link> page.
        </p>
        <button type="button" onClick={onClose} className="mt-1 h-9 cursor-pointer self-start rounded-[10px] border border-line-2 bg-panel-2 px-3.5 text-[13px] text-soft">Close</button>
      </section>
    );
  }

  return (
    <section className="card flex flex-col gap-4 px-5 py-[18px]" aria-label="Deploy to paper">
      <CardTitle aside="No real money">Deploy to paper trading</CardTitle>
      <p className="text-[13px] text-muted">
        Runs this exact run's rules forward on new EOD data. Every order passes the risk engine; fills are simulated at the next open with the same costs and slippage as the backtest.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1.5 sm:col-span-1"><span className="text-xs text-muted">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} className={field} /></label>
        <label className="flex flex-col gap-1.5"><span className="text-xs text-muted">Paper capital (₹)</span>
          <input type="number" min={10000} step={100000} value={capital} onChange={(e) => setCapital(Number(e.target.value) || 0)} className={`${field} num`} /></label>
        <label className="flex flex-col gap-1.5"><span className="text-xs text-muted">Risk profile</span>
          {profiles.length ? (
            <select value={profileId} onChange={(e) => setProfileId(e.target.value)} className={field}>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : (
            <button type="button" onClick={() => void createDefault()} className="h-10 cursor-pointer rounded-[10px] border border-dashed border-line-2 text-[13px] text-soft hover:text-fg">Create the default profile</button>
          )}
        </label>
      </div>

      <div className="rounded-xl border border-line bg-panel-2 px-4 py-2">
        <GateChecklist checks={checks} />
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <label className="inline-flex cursor-pointer items-center gap-2 text-soft">
          <input type="checkbox" className="size-4 accent-[#7CF0C8]" checked={!!run.critique_reviewed_at} onChange={() => void toggleReviewed()} />
          I've read the Analyst's critique of this run and considered its points
        </label>
        {!critiqueAsked && !run.critique_reviewed_at && <span className="text-xs text-amber">Use "Ask analyst to critique" above first.</span>}
      </div>

      {error && <p className="text-[13px] text-down-soft" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" disabled={!ready || busy || capital < 10000 || !name.trim()} onClick={() => void submit()}
          className="h-10 cursor-pointer rounded-[11px] bg-fg px-[18px] text-[13px] font-semibold text-bg disabled:cursor-not-allowed disabled:opacity-40">
          {busy ? "Requesting…" : "Request deployment"}
        </button>
        <button type="button" onClick={onClose} className="h-10 cursor-pointer rounded-[11px] border border-line-2 bg-panel-2 px-4 text-[13px] text-soft">Cancel</button>
        {!ready && <span className="text-xs text-muted">Blocked until every check passes.</span>}
      </div>
    </section>
  );
}
