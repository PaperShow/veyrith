import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { shortDate } from "../lib/format";
import { latestAsOf, useMarketData } from "../lib/overview";
import { isDemo, supabase } from "../lib/supabase";
import { LogoMark, LogoutIcon, SearchIcon } from "./ui";

const NAV = [
  { to: "/markets", label: "Markets" },
  { to: "/analyze", label: "Analyze" },
  { to: "/screener", label: "Screener" },
  { to: "/strategy-lab", label: "Strategy Lab" },
  { to: "/portfolio", label: "Portfolio" },
];

function SymbolSearch() {
  const { overview } = useMarketData();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const listId = useId();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const rows = overview.data ?? [];
    const term = q.trim().toUpperCase();
    if (!term) return;
    const hit =
      rows.find((r) => r.symbol === term) ??
      rows.find((r) => r.symbol.startsWith(term)) ??
      rows.find((r) => r.name.toUpperCase().includes(term));
    if (hit) {
      navigate(`/analyze/${encodeURIComponent(hit.symbol)}`);
      setQ("");
    }
  };

  return (
    <form onSubmit={submit} role="search" className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[11px] border border-line bg-panel px-3 text-muted sm:max-w-[300px]">
      <SearchIcon />
      <label className="sr-only" htmlFor={`${listId}-input`}>Search symbols</label>
      <input
        id={`${listId}-input`}
        list={listId}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search Nifty 50 symbols"
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-muted"
      />
      <datalist id={listId}>
        {(overview.data ?? []).map((r) => (
          <option key={r.symbol} value={r.symbol}>{r.name}</option>
        ))}
      </datalist>
    </form>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { overview } = useMarketData();
  const { session } = useAuth();
  const asOf = latestAsOf(overview.data);
  const initials = (session?.user.email ?? "?").slice(0, 2).toUpperCase();

  return (
    <div className="min-h-screen">
      <header className="border-b border-[#1A1E25] bg-bar">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3.5 sm:px-7">
          <Link to="/markets" className="flex items-center gap-2.5">
            <LogoMark />
            <span className="text-lg font-semibold tracking-[-0.01em]">Veyrith</span>
          </Link>
          <nav aria-label="Primary" className="order-3 flex w-full gap-1 overflow-x-auto lg:order-none lg:ml-3 lg:w-auto">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                className={({ isActive }) =>
                  `whitespace-nowrap rounded-[9px] px-3.5 py-2 font-medium transition-colors ${
                    isActive ? "bg-[#181C23] text-fg" : "text-muted hover:text-soft"
                  }`
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-3">
            <SymbolSearch />
            <span className="hidden h-10 items-center gap-2 whitespace-nowrap rounded-[11px] border border-line px-3 text-xs text-[#B6BDC8] md:inline-flex">
              <span className={`size-[7px] rounded-full ${isDemo ? "bg-amber" : "bg-mint"}`} />
              {isDemo ? "Local data" : "NSE"} · EOD {shortDate(asOf)}
            </span>
            {supabase && session && (
              <>
                <span title={session.user.email} className="grid size-10 shrink-0 place-items-center rounded-[11px] bg-[#232A33] font-semibold text-soft">
                  {initials}
                </span>
                <button
                  type="button"
                  aria-label="Sign out"
                  onClick={() => supabase!.auth.signOut()}
                  className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-[11px] border border-line bg-panel text-[#B6BDC8] hover:text-fg"
                >
                  <LogoutIcon />
                </button>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto flex max-w-[1440px] flex-col gap-[18px] px-4 pb-12 pt-5 sm:px-7">{children}</main>
    </div>
  );
}
