# Milestone 1: Analyze workspace, Markets, Screener and the Analyst

**Status:** built (2 Dec 2026) · **Depends on:** M0

## 1. Goal

Give a trader one place to study a stock in depth: its chart, technical state, patterns, levels and fundamentals. Add an AI Analyst that explains and compares stocks using only Veyrith's computed numbers.

## 2. Scope

### Delivered

| Screen / part | What it does |
|---|---|
| **Markets** | Index strip; market internals (breadth, trend split, momentum split with headline figures); common patterns; top gainers and losers; a sortable Nifty 50 table |
| **Analyze** | Header with price, change, market cap, P/E, average volume, ATR%, 52-week range bar and returns 1W–1Y. Chart with candles/line, SMA 20/50/200, Bollinger, RSI pane, volume, support/resistance lines, a hover legend and ranges 1M–3Y. Cards for technical read, fundamentals and detected patterns |
| **Screener** | Filters for trend, momentum, sector, pattern, RSI range, maximum P/E and minimum ROE, plus 5 presets |
| **Analyst** | Claude chat panel with four read-only tools: stock snapshot, price history, screen and compare. Suggested questions, a "tools used" trail, Markdown answers and multi-turn conversations |
| **Analyst backends** | Deployed: Supabase Edge Function using an API key (`claude-opus-5-5`). Localhost: `analyst-local/`, which uses your Claude subscription through the Claude Agent SDK |
| **Sign-in** | Email + password or magic link; invite-only |

### Not in M1

News (M3), saved watchlists and alerts (see §8), multi-timeframe charts (daily only).

## 3. How the Analyst stays grounded

- **Every number comes from a tool result.** The system prompt forbids estimating or recalling prices and ratios.
- **The tools are read-only queries** over the computed tables. On the deployed function, queries run as the signed-in user, so row-level security applies.
- **Claude Code's own tools are disabled** on the local backend: no shell, files or web. Anything outside the four tools is denied.
- **No recommendations.** It describes conditions, levels and risks, and declines buy/sell/hold calls or price targets.
- **Safety-filter fallback** (deployed backend): if Claude's safety filter declines a question, the API retries it on a fallback model.
- **Conversation limits:** 80 messages per conversation and 40,000 characters per message (raised in M2 for backtest context).

## 4. Verified

- The Analyst quoted RELIANCE's figures exactly as computed (close ₹1,349.10, support ₹1,298.10, RSI 56.4).
- **Follow-ups keep context:** after a question about RELIANCE, "compare that with ONGC" fetched ONGC without being told which stock "that" was.
- **Screening works:** "uptrend but not overbought" called the screener and explained why it left out KOTAKBANK and TRENT.
- **It flags bad data:** it noticed ONGC's dividend yield looked stale.
- Screens were checked visually at desktop and narrow widths. A layout bug on Markets (dead space in the internals card) was fixed.

## 5. Known gaps

1. **The deployed Analyst has no API key set yet.** In the hosted app it returns an error until `supabase secrets set ANTHROPIC_API_KEY=...` is run.
2. **The local Analyst reads local JSON,** not Supabase. Keep data identical by running the ingest with `--target both`.
3. **Conversations aren't saved.** Refreshing the page loses them.
4. **Daily bars only.** Intraday charts arrive with live data in M5.
5. **Coverage is the Nifty 50 only.** Wider universes are in M6.
6. **Inviting members happens in the Supabase dashboard,** and emails to non-team addresses need custom SMTP (see §8).

## 6. Decisions for you

| # | Decision | Current choice | Alternative |
|---|---|---|---|
| 1 | Analyst model | Claude Opus 5.5, medium effort | Sonnet 5.5 for lower cost on the deployed app |
| 2 | Save conversations | No | Store per user in Supabase, with history in the panel |
| 3 | Member management | Supabase dashboard | In-app Members page with admin role and invites (§8) |

## 7. Acceptance (met)

- Any Nifty 50 stock opens on Analyze with chart, computed read, patterns and fundamentals, from Supabase or local data.
- The Analyst answers questions about one stock, comparisons and screens using only tool data, and refuses recommendations.
- Sign-in is required; data isn't readable anonymously.

## 8. Follow-ups (candidates to slot in before or alongside M3)

| Item | Effort | Notes |
|---|---|---|
| Members page: admin role, invite by email, revoke, first-login "set password" | ~1 hour | Needs custom SMTP (e.g. Resend) to email anyone outside your Supabase team |
| Watchlists | ~half a day | Per user; a Markets tab and an Analyst tool `get_watchlist` |
| Saved Analyst conversations | ~half a day | Table `analyst_threads`; resume from the panel |
| Fundamentals sanity checks | ~1 hour | Shared with M0 §8 |
| Compare view (2–4 stocks side by side) | ~half a day | Reuses the snapshot and chart components |
