import type { ReactNode } from "react";
import {
  IND_META, OP_LABEL, isValue,
  type Condition, type Ind, type Op, type Operand, type StrategyDefinition,
} from "../../lib/strategy";
import { Label } from "../ui";

const field =
  "h-9 rounded-[9px] border border-line-2 bg-[#0E1115] px-2.5 text-[13px] text-fg outline-none focus:border-[#2E5C4E]";
const numField = `${field} num w-[72px]`;

function num(v: string, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function OperandEditor({ value, onChange, allowValue, label }: { value: Operand; onChange: (o: Operand) => void; allowValue: boolean; label: string }) {
  const kind = isValue(value) ? "value" : value.ind;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <select
        aria-label={`${label} indicator`}
        value={kind}
        onChange={(e) => {
          const k = e.target.value;
          if (k === "value") onChange({ value: isValue(value) ? value.value : 50 });
          else {
            const meta = IND_META[k as Ind];
            onChange(meta.period !== undefined ? { ind: k as Ind, period: meta.period } : { ind: k as Ind });
          }
        }}
        className={field}
      >
        {allowValue && <option value="value">Number</option>}
        {(Object.keys(IND_META) as Ind[]).map((k) => (
          <option key={k} value={k}>{IND_META[k].label}</option>
        ))}
      </select>
      {isValue(value) ? (
        <input aria-label={`${label} value`} type="number" step="any" value={value.value} onChange={(e) => onChange({ value: num(e.target.value, value.value) })} className={numField} />
      ) : (
        <>
          {IND_META[value.ind].period !== undefined && (
            <input
              aria-label={`${label} period`}
              type="number"
              min={1}
              max={400}
              value={value.period ?? IND_META[value.ind].period}
              onChange={(e) => onChange({ ...value, period: Math.max(1, Math.round(num(e.target.value, value.period ?? 14))) })}
              className={`${numField} w-[64px]`}
              title="Period"
            />
          )}
          {allowValue && <span className="text-xs text-muted">×</span>}
          {allowValue && <input
            aria-label={`${label} multiplier`}
            type="number"
            step="0.01"
            min={0.01}
            value={value.mult ?? 1}
            onChange={(e) => {
              const m = num(e.target.value, 1);
              const { mult: _drop, ...rest } = value;
              void _drop;
              onChange(m === 1 ? rest : { ...rest, mult: m });
            }}
            className={`${numField} w-[64px]`}
            title="Multiplier"
          />}
        </>
      )}
    </span>
  );
}

function ConditionRow({ c, onChange, onRemove, index }: { c: Condition; onChange: (c: Condition) => void; onRemove: () => void; index: number }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[11px] border border-line bg-panel-2 p-2.5">
      <span className="num grid size-6 shrink-0 place-items-center rounded-md bg-panel-3 text-[11px] text-muted">{index + 1}</span>
      <OperandEditor label={`Condition ${index + 1} left`} value={c.left} onChange={(left) => onChange({ ...c, left })} allowValue={false} />
      <select aria-label={`Condition ${index + 1} operator`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as Op })} className={field}>
        {(Object.keys(OP_LABEL) as Op[]).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
      </select>
      <OperandEditor label={`Condition ${index + 1} right`} value={c.right} onChange={(right) => onChange({ ...c, right })} allowValue />
      <span className="inline-flex items-center gap-1.5 text-xs text-muted">
        for
        <input
          aria-label={`Condition ${index + 1} consecutive days`}
          type="number"
          min={1}
          max={50}
          value={c.for ?? 1}
          onChange={(e) => {
            const n = Math.max(1, Math.round(num(e.target.value, 1)));
            const { for: _f, ...rest } = c;
            void _f;
            onChange(n > 1 ? { ...rest, for: n } : rest);
          }}
          className={`${numField} w-[52px]`}
        />
        day{(c.for ?? 1) > 1 ? "s" : ""}
      </span>
      <button type="button" onClick={onRemove} aria-label={`Remove condition ${index + 1}`} className="ml-auto grid size-8 cursor-pointer place-items-center rounded-lg text-muted hover:bg-panel-3 hover:text-down-soft">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
  );
}

const NEW_COND: Condition = { left: { ind: "close" }, op: ">", right: { ind: "sma", period: 50 } };

function Section({ title, tone, children, aside }: { title: string; tone: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className={`text-xs font-semibold uppercase tracking-[0.06em] ${tone}`}>{title}</span>
        {aside}
      </div>
      {children}
    </div>
  );
}

function ConditionList({ conds, onChange, empty }: { conds: Condition[]; onChange: (c: Condition[]) => void; empty: string }) {
  return (
    <div className="flex flex-col gap-2">
      {conds.length === 0 && <p className="text-[13px] text-muted">{empty}</p>}
      {conds.map((c, i) => (
        <ConditionRow
          key={i}
          index={i}
          c={c}
          onChange={(nc) => onChange(conds.map((x, k) => (k === i ? nc : x)))}
          onRemove={() => onChange(conds.filter((_, k) => k !== i))}
        />
      ))}
      <button
        type="button"
        onClick={() => onChange([...conds, structuredClone(NEW_COND)])}
        disabled={conds.length >= 12}
        className="h-[30px] cursor-pointer self-start rounded-full border border-line-2 bg-panel-2 px-3 text-xs text-soft hover:text-fg disabled:opacity-40"
      >
        + Add condition
      </button>
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-soft">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[#7CF0C8]" />
      {label}
    </label>
  );
}

export function RuleBuilder({ def, onChange }: { def: StrategyDefinition; onChange: (d: StrategyDefinition) => void }) {
  const set = (patch: Partial<StrategyDefinition>) => onChange({ ...def, ...patch });
  const stop = def.stop;
  const rank = def.rank ?? { by: { ind: "roc", period: 63 } as Operand, order: "desc" as const };

  return (
    <div className="flex flex-col gap-6">
      <Section title="Entry · all true" tone="text-mint-soft">
        <ConditionList conds={def.entry.all} onChange={(all) => set({ entry: { all } })} empty="Add at least one entry condition." />
      </Section>

      <Section title="Exit · any true" tone="text-down-soft">
        <ConditionList
          conds={def.exit?.any ?? []}
          onChange={(any) => set({ exit: any.length ? { any } : null })}
          empty="No rule-based exit; trades close on stop, target or time."
        />
      </Section>

      <Section title="Stops, targets & time" tone="text-amber">
        <div className="flex flex-col gap-3 rounded-[11px] border border-line bg-panel-2 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Label className="w-16">Stop</Label>
            <select
              aria-label="Stop type"
              value={stop?.type ?? "none"}
              onChange={(e) => {
                const t = e.target.value;
                set({ stop: t === "none" ? null : t === "atr" ? { type: "atr", mult: 2, period: 14, trail: stop?.trail ?? false } : { type: "pct", value: 8, trail: stop?.trail ?? false } });
              }}
              className={field}
            >
              <option value="none">None</option>
              <option value="atr">ATR multiple</option>
              <option value="pct">Percent</option>
            </select>
            {stop?.type === "atr" && (
              <>
                <input aria-label="Stop ATR multiple" type="number" step="0.1" min={0.1} value={stop.mult} onChange={(e) => set({ stop: { ...stop, mult: num(e.target.value, stop.mult) } })} className={numField} />
                <span className="text-xs text-muted">× ATR(</span>
                <input aria-label="Stop ATR period" type="number" min={1} value={stop.period ?? 14} onChange={(e) => set({ stop: { ...stop, period: Math.round(num(e.target.value, 14)) } })} className={`${numField} w-[56px]`} />
                <span className="text-xs text-muted">)</span>
              </>
            )}
            {stop?.type === "pct" && (
              <>
                <input aria-label="Stop percent" type="number" step="0.5" min={0.1} value={stop.value} onChange={(e) => set({ stop: { ...stop, value: num(e.target.value, stop.value) } })} className={numField} />
                <span className="text-xs text-muted">% below entry</span>
              </>
            )}
            {stop && <span className="ml-1"><Toggle label="Trailing" checked={!!stop.trail} onChange={(trail) => set({ stop: { ...stop, trail } })} /></span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Label className="w-16">Target</Label>
            <select
              aria-label="Target type"
              value={def.target?.type ?? "none"}
              onChange={(e) => {
                const t = e.target.value;
                set({ target: t === "none" ? null : { type: t as "r" | "pct", value: t === "r" ? 3 : 15 } });
              }}
              className={field}
            >
              <option value="none">None</option>
              <option value="r">R multiple</option>
              <option value="pct">Percent</option>
            </select>
            {def.target && (
              <>
                <input aria-label="Target value" type="number" step="0.5" min={0.1} value={def.target.value} onChange={(e) => set({ target: { ...def.target!, value: num(e.target.value, def.target!.value) } })} className={numField} />
                <span className="text-xs text-muted">{def.target.type === "r" ? "× initial risk" : "% above entry"}</span>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Label className="w-16">Time</Label>
            <Toggle label="Exit after" checked={def.time_stop != null} onChange={(on) => set({ time_stop: on ? 30 : null })} />
            {def.time_stop != null && (
              <>
                <input aria-label="Time stop sessions" type="number" min={1} max={500} value={def.time_stop} onChange={(e) => set({ time_stop: Math.max(1, Math.round(num(e.target.value, 30))) })} className={numField} />
                <span className="text-xs text-muted">sessions</span>
              </>
            )}
          </div>
        </div>
      </Section>

      <Section title="Sizing & ranking" tone="text-violet">
        <div className="flex flex-col gap-3 rounded-[11px] border border-line bg-panel-2 p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            Risk
            <input aria-label="Risk per trade percent" type="number" step="0.25" min={0.1} max={10} value={def.sizing.risk_pct} onChange={(e) => set({ sizing: { ...def.sizing, risk_pct: num(e.target.value, 1) } })} className={numField} />
            % per trade · max
            <input aria-label="Max open positions" type="number" min={1} max={50} value={def.sizing.max_positions} onChange={(e) => set({ sizing: { ...def.sizing, max_positions: Math.round(num(e.target.value, 8)) } })} className={`${numField} w-[56px]`} />
            positions · cap
            <input aria-label="Max position size percent" type="number" min={1} max={100} value={def.sizing.max_position_pct} onChange={(e) => set({ sizing: { ...def.sizing, max_position_pct: num(e.target.value, 20) } })} className={`${numField} w-[60px]`} />
            % each
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            When more signals than slots, prefer
            <select aria-label="Rank order" value={rank.order} onChange={(e) => set({ rank: { ...rank, order: e.target.value as "asc" | "desc" } })} className={field}>
              <option value="desc">highest</option>
              <option value="asc">lowest</option>
            </select>
            <OperandEditor label="Rank by" value={rank.by} onChange={(by) => set({ rank: { ...rank, by } })} allowValue={false} />
          </div>
        </div>
      </Section>
    </div>
  );
}
