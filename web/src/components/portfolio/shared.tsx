import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { DeploymentStatus, GateCheck } from "../../lib/portfolio";
import { Pill } from "../ui";

export const lakh = (n: number | null | undefined) =>
  n == null ? "—" : Math.abs(n) >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : `₹${(n / 1e5).toFixed(2)} L`;

const STATUS: Record<DeploymentStatus, { tone: "positive" | "warn" | "negative" | "neutral" | "info"; label: string }> = {
  active: { tone: "positive", label: "Active · paper" },
  paused: { tone: "warn", label: "Paused" },
  stopped: { tone: "neutral", label: "Stopped" },
  pending: { tone: "info", label: "Gate check pending" },
  rejected: { tone: "negative", label: "Gate not met" },
};

export const StatusPill = ({ status }: { status: DeploymentStatus }) => <Pill tone={STATUS[status].tone}>{STATUS[status].label}</Pill>;

export function GateChecklist({ checks }: { checks: GateCheck[] }) {
  return (
    <ul className="flex flex-col" aria-label="Promotion gate">
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-3 border-t border-line-soft py-2 text-[13px] first:border-t-0">
          <span aria-hidden="true" className={`mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full text-[11px] font-bold ${c.ok ? "bg-[#16302A] text-mint" : "bg-[#3A2219] text-down"}`}>
            {c.ok ? "✓" : "✕"}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-soft">{c.label} <span className="sr-only">{c.ok ? "passed" : "not met"}</span></span>
            {c.detail && <span className="text-xs text-muted">{c.detail}</span>}
          </span>
          <span className="num text-right text-xs text-soft">{String(c.value ?? "—")}</span>
          <span className="w-[130px] text-right text-xs text-muted">{c.required}</span>
        </li>
      ))}
    </ul>
  );
}

/** How much of a limit is used: 0–100%+ bar, amber from 75%, orange at the limit. */
export function Meter({ label, used, limit, unit = "%", note }: { label: string; used: number | null; limit: number; unit?: string; note?: string }) {
  const share = used == null || limit <= 0 ? 0 : Math.max(0, used) / limit;
  const color = share >= 1 ? "#FF8A5B" : share >= 0.75 ? "#F2CF7A" : "#5BE3B0";
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-[13px]">
        <span className="text-soft">{label}</span>
        <span className="num text-xs text-muted">
          <span className="text-fg">{used == null ? "—" : `${used.toFixed(1)}${unit}`}</span> / {limit}{unit}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-panel-3" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used ?? 0}>
        <div className="h-full rounded-full" style={{ width: `${Math.min(100, share * 100)}%`, background: color }} />
      </div>
      {note && <span className="text-[11px] text-muted">{note}</span>}
    </div>
  );
}

/** A modal that requires a reason, with an optional second confirmation step. */
export function ReasonDialog({
  title, body, confirmLabel, tone = "danger", secondStep, onConfirm, onClose,
}: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  tone?: "danger" | "neutral";
  secondStep?: string;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<1 | 2>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    input.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [busy, onClose]);

  const go = async () => {
    if (reason.trim().length < 3) return setError("Give a reason (at least 3 characters).");
    if (secondStep && step === 1) return setStep(2);
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const btn = tone === "danger" ? "bg-[#E0764C] text-[#1A0D07]" : "bg-fg text-bg";

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} className="card flex w-full max-w-[460px] flex-col gap-4 p-6">
        <h2 id={`${id}-t`} className="text-[17px] font-semibold">{title}</h2>
        {step === 1 ? (
          <>
            <div className="text-[13px] leading-relaxed text-soft">{body}</div>
            <label className="flex flex-col gap-1.5" htmlFor={`${id}-r`}>
              <span className="text-xs text-muted">Reason (kept in the risk log)</span>
              <textarea
                id={`${id}-r`}
                ref={input}
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="rounded-[10px] border border-line-2 bg-panel-2 px-3 py-2 text-[13px] text-fg outline-none focus:border-[#2E5C4E]"
              />
            </label>
          </>
        ) : (
          <p className="rounded-[10px] border border-[#4A3D1E] bg-[#1C1910] p-3 text-[13px] leading-relaxed text-amber" role="alert">{secondStep}</p>
        )}
        {error && <p className="text-[13px] text-down-soft" role="alert">{error}</p>}
        <div className="flex justify-end gap-2.5">
          <button type="button" disabled={busy} onClick={onClose} className="h-10 cursor-pointer rounded-[11px] border border-line-2 bg-panel-2 px-4 text-[13px] text-soft hover:text-fg">
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={() => void go()} className={`h-10 cursor-pointer rounded-[11px] px-4 text-[13px] font-semibold disabled:opacity-50 ${btn}`}>
            {secondStep && step === 1 ? "Continue" : busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
