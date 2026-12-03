"""Symbol mapping, noise filtering, categories and the session-date (look-ahead) rule."""
from datetime import datetime, timedelta, timezone

import pandas as pd

from veyrith_worker.news import classify, sources, symbols
from veyrith_worker.news.events import session_date

IST = timezone(timedelta(hours=5, minutes=30))


def syms(text):
    return sorted(s for s, _, _ in symbols.match(text))


def test_exact_company_names():
    assert syms("HDFC Bank Q2 profit rises 11%") == ["HDFCBANK"]
    assert syms("Tata Steel and JSW Steel rally on China stimulus") == ["JSWSTEEL", "TATASTEEL"]
    assert syms("Larsen & Toubro bags mega order") == ["LT"]
    assert syms("M&M SUV sales jump 20%") == ["M&M"]


def test_group_names_are_not_mapped_loosely():
    assert syms("Tata group to invest in semiconductors") == []
    assert syms("Adani group stocks under pressure") == []
    assert syms("HDFC AMC net inflows rise") == []          # not HDFC Bank or HDFC Life
    assert syms("Bajaj Housing Finance IPO subscribed") == []


def test_sbi_vs_sbi_life():
    assert syms("SBI Life premium growth slows") == ["SBILIFE"]
    assert syms("SBI cuts lending rates") == ["SBIN"]
    assert syms("SBI and SBI Life both gain") == ["SBILIFE", "SBIN"]


def test_bse_exchange_not_mapped_to_bse_ltd():
    assert syms("Sensex ends 300 points higher on BSE") == []
    assert syms("BSE Ltd shares hit record high") == ["BSE"]


def test_acronyms_are_case_sensitive():
    assert syms("TCS wins deal") == ["TCS"]
    assert syms("The tcs protocol") == []
    assert syms("ITC to raise cigarette prices") == ["ITC"]
    assert syms("ITC Hotels shares jump 9% after block deal") == []


def test_reliance_group_companies_excluded():
    assert syms("Reliance Power shares hit upper circuit") == []
    assert syms("Reliance Industries Q3 results") == ["RELIANCE"]


def test_generic_phrases_not_mapped_confidently():
    assert syms("EIB approves 230 million euro facility for Hungarian power grid") == []
    conf = {s: c for s, _, c in symbols.match("America's Power Grid Expansion Faces a Hardware Shortage")}
    assert conf.get("POWERGRID", 0) < 0.8          # title case: kept but hidden
    assert syms("Power Grid Corporation bags transmission project") == ["POWERGRID"]
    assert syms("RRB NTPC Graduate CBT 1 Exam Date 2026 Out") == []
    assert syms("NTPC Plans 4.8 GW Thermal Capacity Addition") == ["NTPC"]
    assert syms("Indigo Paints Share Buyback: Board to Consider Proposal") == []
    assert syms("IndiGo flight overshoots runway in Srinagar") == ["INDIGO"]
    assert syms("Indigo CEO faces workplace probe") == ["INDIGO"]
    assert syms("Talwiinder to Headline R&B Nite at Mood Indigo 2026") == []
    assert syms("PLT energia, Project Indigo BESS (Texas) complete financing") == []


def test_soft_aliases_get_lower_confidence():
    conf = {s: c for s, _, c in symbols.match("Zomato parent Eternal Ltd reports loss")}
    assert conf["ETERNAL"] == 0.95  # best alias wins
    conf2 = {s: c for s, _, c in symbols.match("Zomato delivery times improve")}
    assert conf2["ETERNAL"] == 0.7


def test_noise_filter():
    assert sources.is_noise("Reliance Industries Share Price - Live NSE: RELIANCE")
    assert sources.is_noise("Stocks to buy today: 5 picks")
    assert not sources.is_noise("Reliance Industries Q2 profit beats estimates")


def test_categories():
    assert classify.categorise("Infosys Q2 results: net profit up 5%") == "results"
    assert classify.categorise("Coal India declares interim dividend of ₹15") == "dividend"
    assert classify.categorise("Jefferies upgrades Titan, raises target price") == "rating"
    assert classify.categorise("BEL bags orders worth ₹600 crore") == "order"
    assert classify.categorise("SEBI imposes penalty on promoter entity") == "regulatory"


def test_session_date_cutoff_and_weekends():
    cal = pd.DatetimeIndex(pd.bdate_range("2026-11-30", "2026-12-04"))
    # During market hours -> same session
    assert session_date(datetime(2026, 12, 2, 11, 0, tzinfo=IST), cal).isoformat() == "2026-12-02"
    # After 15:30 IST -> next session (no look-ahead into the same day's close)
    assert session_date(datetime(2026, 12, 2, 15, 45, tzinfo=IST), cal).isoformat() == "2026-12-03"
    # UTC input is converted to IST first: 10:30 UTC = 16:00 IST
    assert session_date(datetime(2026, 12, 2, 10, 30, tzinfo=timezone.utc), cal).isoformat() == "2026-12-03"
    # Friday evening and weekend -> Monday
    assert session_date(datetime(2026, 12, 4, 18, 0, tzinfo=IST), None).isoformat() == "2026-12-07"
    assert session_date(datetime(2026, 12, 5, 10, 0, tzinfo=IST), None).isoformat() == "2026-12-07"
    # Before the known calendar -> weekday rule, never snapped to the calendar's first day
    assert session_date(datetime(2007, 10, 18, 11, 0, tzinfo=IST), cal).isoformat() == "2007-10-18"
    # US Eastern 05:00 = 15:30 IST -> reacts next session
    et = timezone(timedelta(hours=-5))
    assert session_date(datetime(2027, 1, 15, 5, 0, tzinfo=et), None).isoformat() == "2027-01-18"
