# Milestone 6: Expansion

**Status:** planned · **Depends on:** M2 (all parts); M4 for parts that trade; M5 for live options data · **Estimate:** per part, below

M6 is a set of independent parts, each with its own value, cost and data needs. Each gets a short spec review like M2's before it's built.

| Part | What | Why it matters | Rough effort | Main dependency |
|---|---|---|---|---|
| 6a | Wider universe, point-in-time membership, total-return benchmark | Removes survivorship bias; more opportunities | 1 week (+ data cost) | Historical constituent and delisted-stock data |
| 6b | Market regime detection | Strategies that switch off in bad conditions; better context | 3–5 days | M2 |
| 6c | Machine-learning signals | Combine many weak signals into a ranking | 2–3 weeks | 6a strongly recommended first |
| 6d | Multi-strategy portfolio | Spread risk across strategies; allocate capital sensibly | 1 week | M4 |
| 6e | F&O and options analytics | Index/stock options analysis, then strategies | 3–4 weeks analytics; backtests need paid data | M5 (options chain via broker) |
| 6f | Specialist agents | Split the Analyst when one agent has too many tools | 1 week | M3–M4 tool count |

**Recommended order:** 6a → 6b → 6d → 6c → 6e, with 6f when needed. 6a comes first because every later part's backtests are more trustworthy without survivorship bias. Options (6e) comes last because historical options data is costly and options carry the most risk.

---

## 6a. Wider universe, point-in-time membership, total-return benchmark

**Goal:** backtests that don't know the future composition of the index, across Nifty 100/200/500.

- **Point-in-time membership.** NSE publishes index reconstitutions; build a history of which stocks were in each index on each date. The backtest only considers stocks that were members on the signal date.
- **Delisted and removed stocks.** Free sources often lack their prices, so true point-in-time coverage likely needs a paid historical data vendor. This is the main cost decision.
- **Total-return benchmark.** Use the NIFTY 50 TRI (dividends reinvested) from NSE index data instead of the price index.
- **Liquidity filters** for wider universes: minimum average traded value, and handling of stocks in trade-to-trade or ASM/GSM surveillance.
- **Acceptance:** M2 templates re-run on point-in-time Nifty 50 and Nifty 200; the bias is quantified (current-members vs point-in-time CAGR) and shown in the UI.

## 6b. Market regime detection

**Goal:** a daily label for market conditions that strategies, the Analyst and the risk engine can use.

- **Rules first (transparent):**
  - trend: NIFTY 50 vs its 200-DMA and the slope;
  - volatility: India VIX percentile over 1 year;
  - breadth: % of the universe above its 200-DMA.
  These combine into regimes such as *risk-on trend*, *choppy*, *risk-off/high-vol*.
- **Statistical model later:** a hidden Markov model or clustering on returns and volatility, compared against the rules on stability (how often the label flips).
- **Uses:**
  - a Strategy Lab operand (`regime is risk_on`);
  - per-regime performance in backtest results;
  - the Analyst explains the current regime;
  - the risk engine can lower risk per trade in high-volatility regimes.
- **Acceptance:** the regime history is shown on Markets; a regime filter in a template is measurably different in walk-forward; regime labels don't use future data.

## 6c. Machine-learning signals

**Goal:** rank stocks by expected forward return using many features, validated as strictly as rule-based strategies.

- **Features:** M0 indicators, M3 sentiment and events, 6b regime, fundamentals, and cross-sectional ranks (relative strength within the universe and the sector).
- **Target:** forward 5–20 session return rank within the universe, rather than raw return, which is more stable.
- **Models:** LightGBM/XGBoost, with a linear baseline that the trees must beat.
- **Validation (non-negotiable):**
  - walk-forward with **purging and an embargo**, so overlapping labels don't leak;
  - model hyperparameters tuned only inside training windows;
  - feature importance and stability reported;
  - results after costs compared with the simple-rule baseline.
- **Integration:** an `ml_score(model)` operand in Strategy Lab, so ML is just another ranked condition inside the same engine, risk controls and promotion gate. Models are versioned in a small registry with training window, features and metrics.
- **TimesFM / foundation time-series models:** research experiments only, in notebooks, until they beat the baseline out-of-sample.
- **Acceptance:** an ML-ranked variant of a template beats its rule-only version out-of-sample after costs, or the result is documented as "no edge" and not shipped.

## 6d. Multi-strategy portfolio

**Goal:** run several deployments together with capital allocated by risk, not by hunch.

- **Allocation methods:** equal weight, equal risk (inverse volatility), and a capped risk-parity variant.
- **Correlation monitoring** between deployments; alert when it rises (strategies becoming the same bet).
- **Portfolio-level risk limits** layered over the per-deployment ones (M4).
- **Combined backtest:** run several strategies on shared capital in the engine.
- **Acceptance:** the combined portfolio backtest and paper run work, and the allocation changes are explained in the UI.

## 6e. F&O and options analytics

**Goal:** analyse index and stock options first; build options strategies only after that.

- **Data:**
  - **Live option chains:** come from the M5 broker API (more reliable than scraping NSE).
  - **Historical options data:** needed for backtests and expensive. This is a vendor decision.
  - **Market structure:** lot sizes and expiry calendars change with SEBI/NSE circulars, so they're kept as data, not code.
- **Analytics:**
  - Greeks (Black-Scholes with dividends and an Indian risk-free rate);
  - implied volatility (IV) per strike and expiry, IV rank and percentile, and the volatility smile;
  - open interest (OI) build-up and unwinding, put–call ratio and max pain.
- **Tools:** a payoff and scenario builder for multi-leg positions; expiry-day risk warnings.
- **Strategies later:**
  - defined-risk structures only at first (spreads, not naked short options);
  - their own risk-engine rules: margin, maximum loss, expiry handling.
- **Acceptance:** option-chain analytics match broker-displayed Greeks and IV within tolerance; the payoff builder is checked against hand calculations.

## 6f. Specialist agents

**Goal:** keep the Analyst sharp as its tool set grows.

- **Split when it helps:** when one agent has more than about 15 tools, or tasks need separate context, use specialists:
  - Technical and patterns;
  - Fundamentals and filings;
  - News and sentiment;
  - Strategy critic;
  - Risk reviewer (read-only).
  A coordinating Analyst routes questions and combines the answers.
- **Constraints:**
  - all specialists stay read-only, with no execution tools;
  - every number still comes from tools;
  - the cost per question is measured before and after the split.
- **Acceptance:** better answer quality on a fixed set of test questions at acceptable cost, or the split is not made.

---

## Decisions for you

| # | Decision | Options |
|---|---|---|
| 1 | Order of the parts | Recommended 6a → 6b → 6d → 6c → 6e (6f as needed) |
| 2 | Paid historical data (6a, 6e) | Which vendor, and the budget, for point-in-time equities and options history |
| 3 | Universe size | Nifty 200 (manageable, liquid) or Nifty 500 (more opportunities, more data and liquidity issues) |
| 4 | Options scope | Analytics only, or analytics + defined-risk strategies |
