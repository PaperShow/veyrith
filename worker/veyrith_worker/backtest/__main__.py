"""Run a backtest from the command line.

  python -m veyrith_worker.backtest --template trend_pullback
  python -m veyrith_worker.backtest --definition my_strategy.json --start 2018-01-01 --no-wf
  python -m veyrith_worker.backtest --template trend_pullback --grid entry.all.2.right.value=35,40,45
"""
from __future__ import annotations

import argparse
import json
import logging
import sys

from .data import load_market_data
from .rules import RuleError
from .runner import run
from .templates import TEMPLATES


def _fmt(v, suffix=""):
    return "—" if v is None else f"{v}{suffix}"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--template", choices=sorted(TEMPLATES))
    src.add_argument("--definition", help="path to a strategy JSON file")
    ap.add_argument("--start", default="2016-01-01")
    ap.add_argument("--end")
    ap.add_argument("--capital", type=float, default=1_000_000)
    ap.add_argument("--symbols", nargs="*")
    ap.add_argument("--no-wf", action="store_true", help="skip walk-forward")
    ap.add_argument("--grid", action="append", default=[], help="path=v1,v2,... (repeatable)")
    ap.add_argument("--json", help="write the full results document here")
    ap.add_argument("--refresh", action="store_true", help="re-download bars instead of using today's cache")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.WARNING)

    defn = TEMPLATES[args.template] if args.template else json.load(open(args.definition))
    grid = {}
    for g in args.grid:
        path, _, vals = g.partition("=")
        grid[path] = [float(v) for v in vals.split(",")]
    settings = {"start": args.start, "end": args.end, "capital": args.capital, "symbols": args.symbols,
                "walk_forward": {"enabled": not args.no_wf, "grid": grid or None}}

    data = load_market_data(refresh=args.refresh)
    try:
        r = run(defn, settings, data)
    except RuleError as e:
        print(f"Invalid strategy: {e}", file=sys.stderr)
        return 2

    m, b = r["metrics"], r["benchmark_metrics"]
    print(f"\n{defn.get('name', 'Strategy')}  ·  {r['period']['start']} → {r['period']['end']}  ·  {len(r['universe'])} stocks  ·  {r['runtime_s']}s")
    print(f"{'':24}{'Strategy':>12}{'NIFTY 50':>12}")
    for label, key, suf in [("CAGR", "cagr_pct", "%"), ("Total return", "total_return_pct", "%"),
                            ("Sharpe", "sharpe", ""), ("Sortino", "sortino", ""),
                            ("Max drawdown", "max_drawdown_pct", "%"), ("Volatility", "volatility_pct", "%")]:
        print(f"{label:24}{_fmt(m.get(key), suf):>12}{_fmt(b.get(key), suf):>12}")
    print(f"\nTrades {m.get('trades')}  ·  win rate {_fmt(m.get('win_rate_pct'), '%')}  ·  PF {_fmt(m.get('profit_factor'))}"
          f"  ·  expectancy {_fmt(m.get('expectancy_r'), 'R')}  ·  avg hold {_fmt(m.get('avg_hold_days'))}d"
          f"  ·  exposure {_fmt(m.get('exposure_pct'), '%')}")
    print(f"Exits {m.get('exit_reasons')}")
    print(f"Costs ₹{m.get('total_costs'):,.0f}  ·  CAGR before costs {_fmt(m.get('gross_cagr_pct'), '%')}  ·  drag {_fmt(m.get('cost_drag_pct'), ' pts')}")
    print("Years  " + "  ".join(f"{y['year']}:{_fmt(y['strategy_pct'], '%')}/{_fmt(y['benchmark_pct'], '%')}" for y in r["yearly"]))
    wf = r.get("walk_forward")
    if wf:
        s = wf["summary"]
        print(f"\nWalk-forward ({wf['train_years']}y train / {wf['test_years']}y test, {wf['combinations']} combos): "
              f"{s['passed']}/{s['windows']} passed  ·  OOS CAGR {_fmt(s.get('oos_cagr_pct'), '%')}  ·  OOS Sharpe {_fmt(s.get('oos_sharpe'))}")
        for w in wf["windows"]:
            print(f"  test {w['test'][0]}→{w['test'][1]}  ret {_fmt(w['test_return_pct'], '%'):>8}  sharpe {_fmt(w['test_sharpe']):>6}"
                  f"  nifty {_fmt(w['benchmark_return_pct'], '%'):>8}  trades {w['test_trades']:>3}  {'PASS' if w['passed'] else 'fail'}  {w['params'] or ''}")
    if args.json:
        json.dump(r, open(args.json, "w"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
