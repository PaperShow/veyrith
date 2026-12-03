import { changeColor, pct, price } from "../lib/format";
import { useMarketData } from "../lib/overview";
import { Label, Skeleton } from "./ui";

export function IndexStrip() {
  const { indices } = useMarketData();
  return (
    <section aria-label="Indices" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {indices.loading &&
        Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[78px] rounded-2xl" />)}
      {indices.data?.map((ix) => (
        <div key={ix.symbol} className="card flex flex-col gap-2 px-4 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-semibold">{ix.name}</span>
            <Label>{ix.exchange}</Label>
          </div>
          <div className="flex items-end justify-between gap-2">
            <span className="num text-lg font-medium">{price(ix.last)}</span>
            <span className={`num text-xs ${changeColor(ix.change_pct)}`}>{pct(ix.change_pct)}</span>
          </div>
        </div>
      ))}
    </section>
  );
}
