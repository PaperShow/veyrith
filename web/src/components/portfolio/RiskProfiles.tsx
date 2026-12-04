import { useState } from "react";
import { DEFAULT_LIMITS, LIMIT_META, deleteProfile, saveProfile, type RiskLimits, type RiskProfileRow } from "../../lib/portfolio";
import { CardTitle } from "../ui";

const field = "num h-9 w-[92px] rounded-[9px] border border-line-2 bg-panel-2 px-2 text-right text-[13px] text-fg outline-none focus:border-[#2E5C4E]";

export function RiskProfiles({ profiles, onChanged }: { profiles: RiskProfileRow[]; onChanged: () => void }) {
  const [editing, setEditing] = useState<{ id?: string; name: string; limits: RiskLimits } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const edit = (p?: RiskProfileRow) =>
    setEditing(p ? { id: p.id, name: p.name, limits: { ...DEFAULT_LIMITS, ...p.limits } } : { name: profiles.length ? "Tighter" : "Default", limits: { ...DEFAULT_LIMITS } });

  const save = async () => {
    if (!editing) return;
    for (const m of LIMIT_META) {
      const v = editing.limits[m.key];
      if (!Number.isFinite(v) || v < m.min || v > m.max) return setError(`${m.label} must be between ${m.min} and ${m.max}.`);
    }
    try {
      await saveProfile(editing.name, editing.limits, editing.id);
      setEditing(null);
      setError(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section className="card flex flex-col gap-3 px-5 py-[18px]" aria-label="Risk profiles">
      <CardTitle aside="Limits are copied into a deployment when it starts">Risk profiles</CardTitle>
      {profiles.length === 0 && !editing && (
        <p className="text-[13px] text-muted">A deployment needs a risk profile. Start from the defaults in the M4 spec and adjust.</p>
      )}
      {!editing && (
        <div className="flex flex-col">
          {profiles.map((p) => {
            const l = { ...DEFAULT_LIMITS, ...p.limits };
            return (
              <div key={p.id} className="group flex items-center gap-3 border-t border-line-soft py-2 text-[13px] first:border-t-0">
                <button type="button" onClick={() => edit(p)} className="flex min-w-0 flex-1 cursor-pointer flex-col text-left">
                  <span className="font-medium">{p.name}</span>
                  <span className="truncate text-xs text-muted">
                    {l.risk_per_trade_pct}% risk/trade · {l.max_position_pct}% per stock · {l.max_open_positions} positions · sector {l.max_sector_pct}% · daily loss {l.daily_loss_pct}% · kill at −{l.max_drawdown_pct}%
                  </span>
                </button>
                <button type="button" onClick={async () => { if (confirm(`Delete risk profile "${p.name}"? Running deployments keep their own copy of the limits.`)) { await deleteProfile(p.id).catch((e) => setError(String(e.message ?? e))); onChanged(); } }}
                  className="cursor-pointer px-1 text-xs text-muted opacity-0 hover:text-down-soft focus:opacity-100 group-hover:opacity-100">Delete</button>
              </div>
            );
          })}
          <button type="button" onClick={() => edit()} className="mt-2 h-9 cursor-pointer self-start rounded-[10px] border border-line-2 bg-panel-2 px-3.5 text-[13px] text-soft hover:text-fg">
            + New profile
          </button>
        </div>
      )}
      {editing && (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Name</span>
            <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              className="h-9 rounded-[9px] border border-line-2 bg-panel-2 px-3 text-[13px] text-fg outline-none focus:border-[#2E5C4E]" />
          </label>
          <div className="flex flex-col">
            {LIMIT_META.map((m) => (
              <label key={m.key} className="flex items-center gap-3 border-t border-line-soft py-2 text-[13px]">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-soft">{m.label}</span>
                  <span className="text-[11px] text-muted">{m.help}</span>
                </span>
                <input type="number" min={m.min} max={m.max} step={m.step} value={editing.limits[m.key]}
                  onChange={(e) => setEditing({ ...editing, limits: { ...editing.limits, [m.key]: Number(e.target.value) } })}
                  className={field} aria-label={`${m.label} (${m.unit})`} />
                <span className="w-[110px] text-[11px] text-muted">{m.unit}</span>
              </label>
            ))}
          </div>
          {error && <p className="text-[13px] text-down-soft" role="alert">{error}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => void save()} className="h-9 cursor-pointer rounded-[10px] bg-fg px-4 text-[13px] font-semibold text-bg">Save profile</button>
            <button type="button" onClick={() => { setEditing(null); setError(null); }} className="h-9 cursor-pointer rounded-[10px] border border-line-2 bg-panel-2 px-4 text-[13px] text-soft">Cancel</button>
          </div>
        </div>
      )}
      {!editing && error && <p className="text-[13px] text-down-soft" role="alert">{error}</p>}
    </section>
  );
}
