# Milestone 0: Foundations

**Status:** built (2 Dec 2026) · **Depends on:** nothing

## 1. Goal

Put the plumbing in place that every later feature relies on:
- reliable end-of-day (EOD) market data for the Nifty 50, behind an interface that a broker feed can replace later;
- computed analytics stored in one place;
- secure, invite-only access;
- a React app shell in the agreed visual style.

## 2. Scope

### Delivered

| Area | What exists |
|---|---|
| Data provider interface | `DataProvider` with `get_daily_bars`, `get_fundamentals`, `get_index_quotes`, `get_benchmark_bars` |
| First provider | Yahoo Finance via `yfinance`: adjusted daily OHLCV, basic fundamentals, headline indices |
| Universe | Nifty 50 from NSE's official constituents CSV, with a saved copy as fallback |
| Quant worker | Python 3.9: indicators, pattern detection, per-stock snapshot, ingest CLI |
| Database | Supabase Postgres (project "Veyrith", Sydney region) with row-level security |
| Auth | Supabase Auth, invite-only (open sign-up disabled), email + password or magic link |
| Web app shell | React 19 + Vite + Tailwind 4, dark theme, navigation, symbol search, data-status chip |
| Local mode | The app runs from local JSON with no Supabase (useful for development) |
| Scheduling | GitHub Actions workflow for a weekday 17:00 IST ingest (inactive until the code is on GitHub) |

### Not in M0

The analysis features themselves (M1), backtests (M2), news (M3), anything that trades (M4–M5).

## 3. How data flows

```
NSE constituents CSV ─┐
Yahoo Finance ────────┴▶ DataProvider ─▶ ingest.py ─▶ indicators.py ─▶ patterns.py ─▶ analysis.py
                                                       │
                                     ┌─────────────────┴──────────────────┐
                                     ▼                                    ▼
                           Supabase (production)                web/public/demo/*.json (local)
```

- **Daily run, after 16:00 IST:** fetches about 5 years of bars, recomputes everything, and writes the last 10 sessions. `--full` writes all history (first load or backfill).
- **Prices are adjusted** for splits, bonuses and dividends, so indicators don't jump on corporate actions.
- **Every run is logged** in `ingest_runs`: provider, symbols OK/failed, status.

## 4. Computed analytics (shared by M1, M2 and the Analyst)

| Kind | Items |
|---|---|
| Indicators | SMA 20/50/200, EMA 20, RSI 14 (Wilder), MACD 12/26/9, ATR 14 (Wilder), Bollinger 20/2, 20-day average volume |
| Patterns | Higher lows, lower highs, inside bar, bullish/bearish engulfing, 50-DMA streak, golden/death cross, near 52-week high/low, volume spike, Bollinger squeeze |
| Snapshot | Trend (close vs 50/200-DMA), momentum (RSI bands), volatility regime (ATR% vs 1-year median), volume state (20-day up/down volume), support and resistance from swing points, returns 1W–1Y, 52-week range |

## 5. Database

| Table / view | Purpose | Who can read / write |
|---|---|---|
| `instruments` | Symbol, name, sector, ISIN, index membership | Signed-in read · worker writes |
| `daily_bars` | Adjusted OHLCV (about 62k rows) | Signed-in read · worker writes |
| `indicators` | Indicator values per symbol-day | Signed-in read · worker writes |
| `fundamentals` | Latest P/E, P/B, ROE, D/E, growth, yield, beta | Signed-in read · worker writes |
| `snapshots` | One computed read per symbol | Signed-in read · worker writes |
| `index_quotes` | NIFTY 50, BANK NIFTY, SENSEX, NIFTY IT, INDIA VIX | Signed-in read · worker writes |
| `ingest_runs` | Ingest audit log | Signed-in read · worker writes |
| `profiles` | One row per user, created by trigger | Own row only |
| `stock_overview` (view) | Instruments + snapshot + fundamentals | Inherits the rules above |

Anonymous access returns nothing (verified). The service-role key lives only in the root `.env` on the worker machine.

## 6. Verified

- All 50 stocks ingested into both Supabase and local JSON with no failures.
- Row counts match: 62,305 bars and 62,305 indicator rows.
- Anonymous reads return 0 rows, and the Analyst function rejects callers who aren't signed in (401).
- The app builds and type-checks, with visual checks at desktop and narrow widths.

## 7. Known gaps and risks

1. **Data licensing.** Yahoo Finance is unofficial and not licensed for redistribution. It's fine for private research; replace it before a wider audience (see M5).
2. **Fundamentals quality.** Free data can be stale or use inconsistent units (for example ONGC's 9.5% dividend yield). The Analyst is instructed to flag oddities. A unit check is planned below.
3. **Only current constituents.** There's no point-in-time index membership, which causes survivorship bias in backtests (see M2 §7, M6).
4. **The scheduler isn't active yet.** The daily ingest runs only when started by hand until the repo is on GitHub with secrets.
5. **Python 3.9 is the system Python.** It works, but it's end-of-life. Move the worker to 3.12 when convenient.
6. **No hosting for the web app yet.** It runs on localhost, and sign-in links point to `http://localhost:5173`.

## 8. Follow-ups (small, scheduled into M1–M3 as convenient)

| Item | Why |
|---|---|
| Put the code on GitHub; add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` secrets | Activates the daily ingest |
| Sanity checks on fundamentals (yield > 15%, P/E < 0, D/E > 10 flagged) | Catch unit and data errors before users see them |
| Tests for `indicators.py` against known reference values | Indicators feed everything downstream |
| Upgrade the worker to Python 3.12 | Security and library support |
| Host the web app (Vercel or Netlify) and update the Supabase site URL | Let group members use it without your laptop |

## 9. Decisions for you

| # | Decision | Current choice | Alternative |
|---|---|---|---|
| 1 | Where the daily ingest runs | GitHub Actions (needs the repo on GitHub) | Cron on your Mac, or a small VM |
| 2 | Web hosting | Not yet; localhost | Vercel (simple, free tier) |
| 3 | Paid data source timing | At M5, together with broker integration | Earlier, if the group grows before M5 |
