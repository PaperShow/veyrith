import { createContext, useContext, type ReactNode } from "react";
import { data } from "./data";
import type { IndexQuote, OverviewRow } from "./types";
import { useAsync, type AsyncState } from "./useAsync";

interface MarketData {
  overview: AsyncState<OverviewRow[]>;
  indices: AsyncState<IndexQuote[]>;
}

const Ctx = createContext<MarketData | null>(null);

/** Loads the universe overview and index quotes once for the whole app. */
export function MarketDataProvider({ children }: { children: ReactNode }) {
  const overview = useAsync(() => data.overview(), []);
  const indices = useAsync(() => data.indices(), []);
  return <Ctx.Provider value={{ overview, indices }}>{children}</Ctx.Provider>;
}

export function useMarketData(): MarketData {
  const v = useContext(Ctx);
  if (!v) throw new Error("useMarketData outside MarketDataProvider");
  return v;
}

/** Latest as-of date across the universe. */
export function latestAsOf(rows: OverviewRow[] | null): string | null {
  if (!rows?.length) return null;
  return rows.reduce((m, r) => (r.as_of > m ? r.as_of : m), rows[0].as_of);
}
