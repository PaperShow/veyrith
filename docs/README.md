# Veyrith roadmap

Veyrith is an analysis workspace for Indian equities, growing step by step into research, validation, paper trading and finally controlled live execution. Each milestone has its own spec: what it delivers, how it works, what can go wrong, the decisions that need your input, and how we know it's done.

**Core principle:** AI for intelligence, quantitative models for decisions, independent risk controls for execution.

## Milestones

| # | Milestone | Status | Spec |
|---|---|---|---|
| M0 | Foundations: data pipeline, Supabase, auth, app shell | Built | [milestone-0-foundations.md](milestone-0-foundations.md) |
| M1 | Analyze workspace, Markets, Screener, Claude Analyst | Built | [milestone-1-analyze-and-analyst.md](milestone-1-analyze-and-analyst.md) |
| M2 | Strategy Lab: rules, backtests, walk-forward, critique | Built, decisions pending | [milestone-2-strategy-lab.md](milestone-2-strategy-lab.md) |
| M3 | News, events and sentiment | Built (filings deferred to M5) | [milestone-3-news-and-sentiment.md](milestone-3-news-and-sentiment.md) |
| M4 | Risk engine, portfolio and paper trading | Built; paper run (2+ months) to start | [milestone-4-risk-and-paper-trading.md](milestone-4-risk-and-paper-trading.md) |
| M5 | Broker integration and controlled live trading | Planned | [milestone-5-broker-and-live.md](milestone-5-broker-and-live.md) |
| M6 | Expansion: F&O/options, regimes, ML, wider universe | Planned | [milestone-6-expansion.md](milestone-6-expansion.md) |

## How the milestones depend on each other

```
M0 Foundations ──▶ M1 Analyze + Analyst ──▶ M2 Strategy Lab ──▶ M4 Risk + Paper ──▶ M5 Broker + Live
                         │                        ▲                    ▲
                         └──▶ M3 News/Sentiment ──┘ (news as signals)   │
                                                                         │
M6 Expansion (options, regimes, ML, wider universe) ─── feeds M2 and M4 ─┘
```

- **M3 can run in parallel with M4.** News adds context to the Analyst and new condition types to Strategy Lab, but nothing downstream requires it.
- **M5 must not start before M4 has run for at least one to three months.** Live trading needs a proven risk engine and paper-trading history.
- **Each part of M6 can be scheduled independently** once M2 and M4 exist.

## Gates that apply to every milestone

1. **Spec first.** A milestone's doc is written and reviewed before or alongside the build, and its "decisions for you" are answered.
2. **Built means verified.** That covers tests where logic is non-trivial, an end-to-end run on real data, and a visual check for UI.
3. **Honest about limits.** Every spec lists known biases and gaps, and the UI shows the ones that affect trust in a number.
4. **No real money without:** a validated strategy (M2), an approved risk profile (M4), paper-trading history (M4), and regulatory checks completed (M5).

## Product boundaries (apply throughout)

- **Analysis and education only.** No buy/sell recommendations to anyone. Signals are for the owner's own strategies.
- **Audience:** a small private group first, by invitation. Opening to a wider audience triggers a review: SEBI Research Analyst/Investment Adviser rules, data licensing, and hosting.
- **Claude only** as the LLM. On localhost the Analyst uses your Claude subscription; the deployed app uses an API key.
