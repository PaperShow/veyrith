const nf2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export const dash = "—";

export function price(n: number | null | undefined): string {
  return n == null ? dash : nf2.format(n);
}

export function rupees(n: number | null | undefined): string {
  return n == null ? dash : `₹${nf2.format(n)}`;
}

export function int(n: number | null | undefined): string {
  return n == null ? dash : nf0.format(n);
}

export function signed(n: number | null | undefined, digits = 2, suffix = ""): string {
  if (n == null) return dash;
  const s = Math.abs(n).toFixed(digits);
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${s}${suffix}`;
}

export const pct = (n: number | null | undefined, digits = 2) => signed(n, digits, "%");

/** Fraction -> percent text, e.g. 0.0876 -> "8.8%" */
export function fracPct(n: number | null | undefined, digits = 1): string {
  return n == null ? dash : `${(n * 100).toFixed(digits)}%`;
}

export function ratio(n: number | null | undefined, digits = 2): string {
  return n == null ? dash : n.toFixed(digits);
}

/** INR amount in Indian units: ₹18.26L Cr, ₹4,520 Cr, ₹12.5 L */
export function inrCompact(n: number | null | undefined): string {
  if (n == null) return dash;
  const cr = n / 1e7;
  if (cr >= 1e5) return `₹${(cr / 1e5).toFixed(2)}L Cr`;
  if (cr >= 1) return `₹${nf0.format(cr)} Cr`;
  return `₹${(n / 1e5).toFixed(1)} L`;
}

/** Share volume in Indian units: 1.77 Cr, 45.2 L */
export function volume(n: number | null | undefined): string {
  if (n == null) return dash;
  if (n >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(1)} L`;
  return nf0.format(n);
}

export function longDate(iso: string | null | undefined): string {
  if (!iso) return dash;
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return dash;
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export const changeColor = (n: number | null | undefined) =>
  n == null || n === 0 ? "text-soft" : n > 0 ? "text-up" : "text-down";
