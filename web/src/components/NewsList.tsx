import { Link } from "react-router-dom";
import type { NewsItem } from "../lib/types";

export const CATEGORY_LABEL: Record<string, string> = {
  results: "Results", dividend: "Dividend", rating: "Rating", order: "Order", deal: "Deal",
  fundraise: "Fundraise", management: "Management", regulatory: "Regulatory", pledge: "Pledge", other: "News",
};

const STOP = new Set(["the", "a", "an", "to", "of", "in", "on", "for", "and", "with", "as", "at", "by", "is", "its", "from", "after", "rs", "₹"]);
const words = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9₹ ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));

/** Collapse the same story reported by several outlets (≥ 50% word overlap, same session). Keeps the newest. */
export function dedupeSimilar(items: NewsItem[]): NewsItem[] {
  const kept: { item: NewsItem; w: Set<string> }[] = [];
  for (const it of items) {
    const w = words(it.title);
    const dup = kept.some((k) => {
      if (k.item.session_date !== it.session_date) return false;
      let inter = 0;
      w.forEach((x) => { if (k.w.has(x)) inter++; });
      return inter / Math.max(1, Math.min(w.size, k.w.size)) >= 0.5;
    });
    if (!dup) kept.push({ item: it, w });
  }
  return kept.map((k) => k.item);
}

export function timeAgo(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function SentimentDot({ item }: { item: NewsItem }) {
  if (!item.sentiment_label || item.sentiment_label === "neutral") return null;
  const pos = item.sentiment_label === "positive";
  return (
    <span
      title={`${pos ? "Positive" : "Negative"} tone (FinBERT ${item.sentiment_score?.toFixed(2)}, a rough signal)`}
      className={`inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium ${pos ? "bg-[#16302A] text-mint-soft" : "bg-[#3A2219] text-down-soft"}`}
    >
      {pos ? "Positive" : "Negative"}
    </span>
  );
}

export function NewsList({ items, showSymbols = false, empty = "No news in this period." }: { items: NewsItem[]; showSymbols?: boolean; empty?: string }) {
  if (items.length === 0) return <p className="border-t border-line-soft pt-3 text-[13px] text-muted">{empty}</p>;
  return (
    <ul className="flex flex-col">
      {items.map((it) => (
        <li key={it.id} className="flex flex-col gap-1.5 border-t border-line-soft py-2.5">
          <a href={it.url} target="_blank" rel="noopener noreferrer" className="text-[13.5px] leading-snug text-fg hover:text-mint-soft">
            {it.title}
          </a>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
            <span>{it.source}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={it.published_at} title={new Date(it.published_at).toLocaleString("en-IN")}>{timeAgo(it.published_at)}</time>
            {it.category !== "other" && (
              <span className="rounded-full border border-line-2 px-2 py-0.5 text-[11px] text-soft">{CATEGORY_LABEL[it.category] ?? it.category}</span>
            )}
            <SentimentDot item={it} />
            {showSymbols && it.symbols?.map((m) => (
              <Link key={m.symbol} to={`/analyze/${encodeURIComponent(m.symbol)}`} className="rounded-md bg-panel-3 px-1.5 py-0.5 font-medium text-soft hover:text-fg">
                {m.symbol}
              </Link>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}
