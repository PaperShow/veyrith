# Milestone 3: News, corporate announcements and sentiment

**Status:** built (3 Dec 2026). Several plan details changed during the build; see §11 · **Depends on:** M0, M1 (M2 for the Strategy Lab parts)

## 1. Goal

Add the "why" behind price moves. That means:
- collecting exchange announcements and market news for every covered stock;
- tagging each item to the right company and scoring its tone;
- showing it next to the chart;
- letting the Analyst and Strategy Lab use it.

Success looks like this: opening a stock that fell 4% shows the result announcement or news that coincided with the move, and the Analyst can summarise it with links.

## 2. Scope

### In M3

| Area | What ships |
|---|---|
| Collection | Scheduled fetch of exchange corporate announcements and news headlines from publisher RSS feeds |
| Symbol mapping | Match each item to Nifty 50 symbols using names, aliases and tickers, with a confidence score |
| Categorisation | Announcements tagged as results, dividend/corporate action, board meeting, order/contract, rating, M&A, management change, pledge/shareholding, regulatory/penalty, or other |
| Sentiment | Score per headline (−1 to +1) and a daily aggregate per stock |
| Event calendar | Upcoming and past results dates, ex-dividend dates, board meetings |
| UI | "News & filings" card on Analyze; event markers on the chart; "Latest filings" feed on Markets; news filters in the Screener |
| Analyst | New tools for news, announcements and the event calendar, so it can explain moves with sources |
| Strategy Lab | New conditions for sentiment, news count and days to/from an event (for example "no entries within 3 days before results") |

### Not in M3

- Full-text article storage (copyright): only headline, link, source and time are stored.
- Social media sentiment.
- Translating Hindi or regional-language news.
- Earnings-call transcripts (a possible later addition).

## 3. Sources

| Source | What | Access | Risk |
|---|---|---|---|
| BSE corporate announcements | Filings with category and PDF link | Public website listings | Unofficial endpoint; can change or block. Respect rate limits |
| NSE corporate announcements | Same, NSE side | Public website, needs session cookies | NSE actively blocks automated clients; may need a fallback to BSE only |
| Publisher RSS (Economic Times Markets, Moneycontrol, Livemint, Business Standard) | Headlines + links | Public RSS | Headlines and links only; check each feed's terms |
| Broker / paid feed (later) | Licensed announcements and news | M5 / paid | Cost |

**Collection frequency:** every 15 minutes during market hours (09:00–16:00 IST), hourly otherwise. Requests are polite and rate-limited, with backoff.

## 4. Pipeline

```
fetchers (BSE, NSE, RSS) ─▶ normalise + de-duplicate (by URL / exchange id)
                         ─▶ symbol mapper (aliases, ISIN, ticker; confidence)
                         ─▶ categoriser (announcement category rules)
                         ─▶ sentiment model (score, label, confidence)
                         ─▶ Supabase: news_items, item_symbols, announcements, sentiment, daily aggregates
```

**Timestamps prevent look-ahead.** Every item keeps `published_at` in IST. For daily analysis and backtests, an item published after 15:30 IST counts toward the **next** session. An item published during market hours counts toward that day's close, but not its open.

**Symbol mapping is where most errors happen.** Ambiguous names ("Tata", "Adani", "Bajaj", "Mahindra") need group-level disambiguation; Tata Steel vs Tata Motors vs Tata Consumer is a common case. Exchange announcements carry the security code, so they map exactly. News headlines are matched with aliases plus a confidence threshold, and low-confidence matches are kept but hidden by default.

## 5. Sentiment model

| Option | Pros | Cons |
|---|---|---|
| **FinBERT** (open-source finance model, runs locally) | Free, fast on CPU, deterministic, no data leaves the machine | Trained on Western financial English, so it may misread Indian market phrasing. Headline-level only |
| **Claude Haiku 5.5 via API** | Understands context and Indian phrasing; can also categorise and summarise | Needs an API key and has a small per-item cost (thousands of headlines a month is still a small bill) |
| **Claude via your subscription** | No API cost | Not suitable for an unattended pipeline. Subscription logins are for interactive personal use |

**Recommendation:** use FinBERT for the automated score, and Claude in the Analyst for on-demand summaries of filings and news. Before trusting either, hand-label about 200 Indian headlines and measure agreement. Switch to Claude Haiku for scoring if FinBERT agrees less than about 70% of the time.

## 6. Data model

| Table | Key fields |
|---|---|
| `news_items` | id, source, url (unique), title, published_at, fetched_at |
| `announcements` | id, exchange, exchange_id (unique), symbol, category, subject, attachment_url, announced_at |
| `item_symbols` | item_id, symbol, match_type (exact/alias), confidence |
| `sentiment` | item_id, model, score (−1..1), label, confidence |
| `sentiment_daily` | symbol, date, items, mean_score, positive, negative |
| `events` | symbol, type (results / ex_dividend / board_meeting), date, source |

All are readable by signed-in users and written by the worker, with the same rules as M0.

## 7. Product surfaces

- **Analyze:**
  - a "News & filings" card with filters for all, filings and news, showing the time, source, category and a sentiment chip;
  - small markers on the chart on dates with filings (hover shows the subject);
  - the next results date in the header.
- **Markets:** a latest filings feed, plus a "results this week" list.
- **Screener:** results within N days; a negative-news spike (≥ 3 negative items in 2 days); recent dividend.
- **Analyst tools:**
  - `get_news(symbol, days)` and `get_announcements(symbol, days, category)`;
  - `get_events(symbol | upcoming)` and `search_news(query, days)`.
  Answers must cite the source and link for any news claim.
- **Strategy Lab operands:**
  - `sentiment(n)`: n-day mean score;
  - `news_count(n)`;
  - `days_to(event)` and `days_since(event)`.

**History limitation:** news history only starts when collection starts. RSS can't be backfilled, and announcements are partly backfillable from exchange archives. A backtest that uses sentiment will only be meaningful after months of collection, and the UI says so.

## 8. Risks

1. **Source blocking or format changes.** Each fetcher fails independently and is logged in `ingest_runs`, and the UI shows when a source is stale.
2. **Wrong symbol matches** put noise next to the wrong chart. This is managed with confidence thresholds, a review list of low-confidence matches, and the alias table kept in code.
3. **Sentiment errors.** Scores are shown as a soft signal with the headline always visible, never as a verdict.
4. **Copyright and terms.** Only headline, link and metadata are stored, never article bodies.

## 9. Decisions for you

| # | Decision | Proposed | Alternative |
|---|---|---|---|
| 1 | News sources | BSE announcements + 3–4 publisher RSS feeds | Add NSE announcements if it stays accessible |
| 2 | Sentiment scoring | FinBERT locally, validated on 200 labelled headlines | Claude Haiku 5.5 via API (needs a key) |
| 3 | Retention | Keep everything (it's small) | Prune news older than 2 years |
| 4 | Collector host | Same machine as the worker | Small VM (also needed for M5) |

## 10. Build plan and acceptance

| Step | Deliverable | Done when |
|---|---|---|
| 1 | Fetchers + de-duplication + tables | 7 consecutive days collected; each source's failure rate is visible |
| 2 | Symbol mapper + categoriser | ≥ 90% precision on 200 sampled items (hand-checked) |
| 3 | Sentiment | Agreement with 200 hand labels measured and reported; model chosen on that number |
| 4 | UI (Analyze card, chart markers, Markets feed, Screener filters) | Visual check on 3 stocks with recent results |
| 5 | Analyst tools | "Why did X fall on <date>?" returns the matching filing or news with links |
| 6 | Strategy Lab operands | The "no entries 3 days before results" rule runs; timestamps tested for look-ahead |

## 11. Build notes and results (3 Dec 2026)

### What changed from the plan

| Plan | What happened | Consequence |
|---|---|---|
| BSE + NSE corporate announcements | **Both refuse automated clients** (BSE: "Access Denied" from its bot protection; NSE: 403). I didn't try to get around this | No exchange filings until a licensed source arrives (broker API in M5, or paid). The UI says so |
| Business Standard RSS | Returns 403 to the collector; dropped | Three publisher feeds remain: Economic Times, Moneycontrol, Livemint |
| — | **Added per-company news search (Google News RSS)**, one query per stock | Most coverage comes from here; each item is still checked against the alias table |
| Announcement categories from exchanges | Categories from headline keywords instead | Rougher; about 80% of items fall in "other" |
| Results/dividend dates from exchanges | **Yahoo Finance**: about 12 years of results dates plus full dividend history | Event rules can be backtested over the full period |
| Separate `sentiment` table | Sentiment columns on `news_items`; confidence filter in the views | Simpler; same behaviour |

### Accuracy measured

| Check | Target | Result |
|---|---|---|
| Symbol mapping precision (100 random confident matches, hand-checked) | ≥ 90% | 93% on the first pass. After fixing aliases ("power grid" as a phrase, RRB NTPC exams, Indigo Paints, Mood Indigo, ITC Hotels as a separate company) the second sample was 99% |
| Sentiment agreement on 200 labelled headlines | ≥ ~70% | **FinBERT 68% overall, 73% at confidence ≥ 0.8, 77% at ≥ 0.9.** Polarity flips (positive↔negative): 6 of 200 |
| Same set, Claude Haiku 5.5 (one-off run) | — | **86.5%, 0 polarity flips** |

The 200 labels were written by Claude (the assistant building this), not by a person; they're in `worker/tests/data/sentiment_eval_200.json` with FinBERT's and Haiku's answers. **Please spot-check them.** Because the labels also come from a Claude model, the Haiku comparison is biased in Haiku's favour. Even so, the difference in polarity flips is large.

**Decision taken for now:** keep FinBERT, because it needs no API key and runs offline. Sentiment is shown only when the model is ≥ 0.8 confident, presented as "a rough signal", and only confident items count in aggregates.

**Recommended:** switch the automated scorer to Claude Haiku once there's an API key. At current volumes (a few hundred headlines a day) the cost is roughly a cent a day. Your Claude subscription isn't meant for unattended background jobs.

### Look-ahead protections (tested)

- Every item is assigned to an IST trading session. Anything published after 15:30 IST counts toward the **next** session; weekends and holidays roll forward.
- Results dates carry both the announcement day (`date`, for display) and the first session that can react (`session_date`, used by backtests). Yahoo stores times in US Eastern time; 05:00 ET is 15:30 IST, which is exactly the cutoff.
- **`days_to_results`** counts down only within 10 sessions of the date and reads 999 otherwise. This limits look-ahead from dates being known in advance. Postponed meetings aren't modelled.
- **News conditions are unknown, not zero, before collection began** (27 Nov 2026), so a news rule can't fire earlier in a backtest. Results using them carry a warning.
- **Live bar dropped:** Yahoo's still-forming bar for today is dropped until 15:45 IST, which prevents a partial day in EOD data. This was found during this build and applies to the ingest too.

### Delivered

- **Collector:** `python -m veyrith_worker.news`, with options:
  - `--target demo|supabase|both`
  - `--events` (refresh results and dividend dates)
  - `--watch` (every 15 min in market hours, hourly otherwise)
  - `--remap` (re-tag stored items after alias changes)
- **Database:**
  - tables `news_items`, `news_item_symbols`, `corporate_events` (with `session_date`) and `news_summary`;
  - views `news_feed` and `sentiment_daily` (both confident-only).
- **First load:** 2,123 headlines across all 50 stocks and 5,069 results/ex-dividend dates.
- **Analyze:**
  - "Results <date>" badge in the header;
  - **R** and **D** markers on the chart (toggle "Events");
  - News card with category filter, a 7-day tone summary, source links and duplicate collapsing;
  - Events card (upcoming and recent).
- **Markets:** a latest-news feed (de-duplicated, tagged with stocks) and upcoming results for the next 45 days.
- **Screener:** "Results within N days" and "News (last 3 days)" filters, plus 2 presets.
- **Analyst:** `get_news`, `get_events` and `search_news` on both backends. Tested: asked why IndiGo was weak, it cited the crude-oil headline with sources. It correctly noted that the DGCA fine and a "Sell" call came out after the close, so they couldn't explain that day's fall.
- **Strategy Lab:**
  - operands `days_to_results`, `days_since_results`, `days_since_ex_div`, `sentiment(n)` and `news_count(n)`;
  - run warnings when they're used.
  - Example result: adding "no entries within 3 sessions before results" to Trend pullback *lowered* CAGR (6.8% → 5.8%) and walk-forward passes (5/8 → 4/8).
- **Tests:** 28 pass in total. They cover symbol mapping, noise filtering, categories, session dates (cutoff, weekends, US-Eastern input, pre-calendar dates), event operands, news-unknown-before-collection and the backtest engine.

### Still open

1. Exchange filings: needs a licensed source (M5 broker API, or a paid feed).
2. Haiku scoring: needs an API key (see above).
3. **Running the collector continuously:** use `--watch` on the worker machine. GitHub Actions isn't suitable, because the collector keeps a local history between runs.
4. Store relevance: noise is filtered, but some low-value items remain (bank-holiday lists, product launches). Category and relevance scoring would improve with an LLM scorer.
