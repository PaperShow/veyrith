import type { ReactNode } from "react";

type Tone = "positive" | "negative" | "neutral" | "warn" | "info" | "ai";

const TONES: Record<Tone, string> = {
  positive: "bg-[#16302A] text-mint-soft",
  negative: "bg-[#3A2219] text-down-soft",
  neutral: "bg-[#1C2129] text-soft",
  warn: "bg-[#2A2416] text-amber",
  info: "bg-[#1B2433] text-[#A9C7FF]",
  ai: "bg-[#211E3A] text-[#C9C0FF]",
};

/** Map a computed state label to a display tone. Descriptive only — not a recommendation. */
export function toneFor(state: string): Tone {
  switch (state) {
    case "Uptrend":
    case "Firm":
    case "Accumulation":
    case "positive":
      return "positive";
    case "Downtrend":
    case "Weak":
    case "Distribution":
    case "negative":
      return "negative";
    case "Overbought":
    case "Oversold":
    case "Elevated":
      return "warn";
    case "Compressed":
      return "info";
    default:
      return "neutral";
  }
}

export function Pill({ children, tone = "neutral", className = "" }: { children: ReactNode; tone?: Tone; className?: string }) {
  return (
    <span className={`inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-full px-2.5 text-xs font-medium ${TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

export const StatePill = ({ state }: { state: string }) => <Pill tone={toneFor(state)}>{state}</Pill>;

export function OutlinePill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center whitespace-nowrap rounded-full border border-line-2 bg-panel-2 px-2.5 text-xs text-soft">
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  options, value, onChange, label,
}: { options: readonly T[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-[10px] border border-line bg-panel-2 p-[3px]">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={o === value}
          onClick={() => onChange(o)}
          className={`h-7 min-w-9 cursor-pointer rounded-[7px] px-2.5 text-xs font-medium transition-colors ${
            o === value ? "bg-[#232A33] text-fg" : "text-muted hover:text-soft"
          }`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

export function Chip({
  active = false, onClick, children, swatch,
}: { active?: boolean; onClick?: () => void; children: ReactNode; swatch?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs transition-colors ${
        active ? "border-[#2E5C4E] bg-[#1C2A26] text-mint-soft" : "border-line-2 bg-panel-2 text-soft hover:border-[#323944]"
      }`}
    >
      {swatch && <span className="h-0.5 w-2.5 rounded-sm" style={{ background: swatch }} />}
      {children}
    </button>
  );
}

export function CardTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-[15px] font-semibold">{children}</h2>
      {aside && <span className="text-xs text-muted">{aside}</span>}
    </div>
  );
}

export const Label = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <span className={`text-xs tracking-[0.02em] text-muted ${className}`}>{children}</span>
);

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-panel-3 ${className}`} />;
}

export function ErrorNote({ message }: { message: string }) {
  return (
    <div className="card border-[#4A2A1E] p-5 text-sm text-down-soft" role="alert">
      {message}
    </div>
  );
}

/* Icons — inline stroke SVGs */
type IconProps = { size?: number; className?: string };
const base = (size: number) => ({
  width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true,
});

export const LogoMark = () => (
  <span className="grid size-[34px] place-items-center rounded-[10px] bg-fg">
    <svg {...base(18)} stroke="#0A0C0F" strokeWidth={2.4}>
      <path d="M3 17l5-5 4 3 8-9" />
      <path d="M15 6h5v5" />
    </svg>
  </span>
);
export const SearchIcon = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
);
export const SparkIcon = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6" />
  </svg>
);
export const SendIcon = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} strokeWidth={2.2} className={className}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);
export const TrendIcon = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M3 17l6-6 4 4 8-8" /></svg>
);
export const TrendDownIcon = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M3 7l6 6 4-4 8 8" /></svg>
);
export const DotIcon = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><circle cx="12" cy="12" r="3" /></svg>
);
export const LogoutIcon = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10" /></svg>
);
export const ArrowUpDown = ({ size = 12, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4" /></svg>
);
