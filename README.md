# Veyrith

An analysis workspace for Indian equities (NSE/BSE). It covers price action, patterns, fundamentals, a screener and an AI analyst grounded in computed data. Strategy backtesting comes next.

> Analysis and education only. Veyrith does not give buy/sell recommendations.

## How it fits together

```
worker/ (Python)                    supabase/                       web/ (React)
 providers/  ── DataProvider ──▶    Postgres (RLS)  ◀── reads ───   Markets · Analyze · Screener
   yfinance (now)                     instruments, daily_bars,       │
   kite/upstox (later)   r             indicators, fundamentals,      ▼
 indicators.py  SMA/EMA/RSI/MACD/     snapshots, index_quotes      functions/analyst  (Claude)
                ATR/Bollinger         stock_overview (view)          tools: snapshot, price
 patterns.py    swing structure,                                     history, screen, compare
                candles, crosses…
 analysis.py    trend/momentum/
                volatility/levels
```

The rule throughout is that **Python computes every number and Claude only explains it.** The analyst can only read data through four read-only tools.

## Quick start (local data, no accounts needed)

```bash
# 1. Fetch Nifty 50 EOD data and compute everything (~1 min)
cd worker
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m veyrith_worker.ingest --target demo     # writes web/public/demo/

# 2. Run the app
cd ../web
npm install
npm run dev                                                 # http://localhost:5173
```

Markets, Analyze, the chart and the Screener all work in this mode.

**Analyst on localhost with your Claude subscription:** in a second terminal run

```bash
cd analyst-local && npm install && npm start                # uses your Claude Code login
```

See [analyst-local/README.md](analyst-local/README.md). The shared or deployed app uses the Supabase function with an API key instead (below).

## Connect Supabase + Claude

1. **Create a Supabase project** at supabase.com, then link it and apply the schema:
   ```bash
   supabase login
   supabase link --project-ref <your-project-ref>
   supabase db push                       # applies supabase/migrations/
   ```
2. **Restrict access to your group.** Under Authentication → Sign In / Providers, turn off "Allow new users to sign up". Invite people from Authentication → Users → Invite. Set Authentication → URL Configuration → Site URL to where the app runs.
3. **Load data**: copy `.env.example` to `.env` and fill in `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, then:
   ```bash
   cd worker && .venv/bin/python -m veyrith_worker.ingest --target supabase --full
   ```
4. **Deploy the analyst** (Claude Opus 5.5):
   ```bash
   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   supabase functions deploy analyst
   ```
5. **Point the web app at Supabase**: copy `web/.env.example` to `web/.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, then restart `npm run dev`. You'll see a sign-in screen.

### Strategy Lab (backtests)

Backtests run in a Python worker that takes queued runs from Supabase. Keep it running while you use Strategy Lab:

```bash
cd worker && .venv/bin/python -m veyrith_worker.backtest_worker
```

Or from the command line, with no app involved:

```bash
.venv/bin/python -m veyrith_worker.backtest --template trend_pullback
.venv/bin/python -m veyrith_worker.backtest --template trend_pullback --grid entry.all.2.right.value=35,40,45
.venv/bin/python -m pytest tests          # engine tests (pip install -r requirements-dev.txt)
```

Spec, engine rules and first results: [docs/milestone-2-strategy-lab.md](docs/milestone-2-strategy-lab.md).

### News and events (M3)

```bash
cd worker
.venv/bin/python -m veyrith_worker.news --target both --events     # one run (first run downloads FinBERT, ~440 MB)
.venv/bin/python -m veyrith_worker.news --target both --watch      # keep collecting: 15 min in market hours, hourly otherwise
```

Spec, accuracy measurements and limits: [docs/milestone-3-news-and-sentiment.md](docs/milestone-3-news-and-sentiment.md).

### Daily updates

Run the worker after market close (after ~16:00 IST, so it doesn't pick up a partial day):

```bash
.venv/bin/python -m veyrith_worker.ingest --target supabase      # recomputes, writes last 10 sessions
```

`.github/workflows/daily-ingest.yml` does this automatically on weekdays at 17:00 IST once the code is on GitHub with the two Supabase secrets set. Each run is logged in the `ingest_runs` table.

## Swapping in a broker / licensed data feed

Implement `DataProvider` in `worker/veyrith_worker/providers/` (`get_daily_bars`, `get_fundamentals`, `get_index_quotes`), register it in `providers/__init__.py`, and set `VEYRITH_PROVIDER`. Nothing else changes.

`yfinance` is unofficial and not licensed for redistribution. It's fine for a small private group doing research, but replace it before opening the app more widely.

## Project layout

| Path | What |
|---|---|
| `worker/veyrith_worker/ingest.py` | CLI: fetch → compute → store |
| `worker/veyrith_worker/indicators.py` | Technical indicators (pandas) |
| `worker/veyrith_worker/patterns.py` | Rule-based pattern detection |
| `worker/veyrith_worker/analysis.py` | Per-stock snapshot (states, levels, stats) |
| `supabase/migrations/` | Schema + row-level security |
| `supabase/functions/analyst/` | Claude analyst: prompt, tools, loop |
| `web/src/pages/` | Markets, Analyze, Screener, Strategy Lab, Login |
| `web/src/lib/data.ts` | Data access, local JSON or Supabase |

## Roadmap

Full specs for every milestone, with decisions to review: [docs/README.md](docs/README.md).

- **M0–M1:** data pipeline, Analyze workspace, screener, Claude analyst
- **M2 (built):** Strategy Lab, with a rule builder, a backtest engine with Indian costs, walk-forward validation and analyst critique
- **M3:** corporate announcements and news sentiment
- **M4:** risk engine + paper trading
- **M5:** broker integration (Kite Connect / Upstox) after regulatory checks
