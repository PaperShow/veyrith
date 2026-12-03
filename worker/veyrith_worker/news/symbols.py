"""Map headlines to Nifty 50 symbols.

Aliases are explicit (not derived from names) because group names are ambiguous:
"Tata", "Adani", "Bajaj", "Mahindra", "HDFC" each cover several companies. Short
acronyms are matched case-sensitively on word boundaries; "BSE" alone is never
mapped to BSE Ltd because it usually means the exchange or the Sensex.
"""
from __future__ import annotations

import re
from typing import Dict, List, Tuple

# symbol -> (case-insensitive aliases, case-sensitive acronyms)
ALIASES: Dict[str, Tuple[List[str], List[str]]] = {
    "ADANIENT": (["Adani Enterprises"], []),
    "ADANIPORTS": (["Adani Ports", "APSEZ"], []),
    "APOLLOHOSP": (["Apollo Hospitals"], []),
    "ASIANPAINT": (["Asian Paints"], []),
    "AXISBANK": (["Axis Bank"], []),
    "BSE": (["BSE Ltd", "BSE Limited", "BSE shares", "BSE stock"], []),
    "BAJAJ-AUTO": (["Bajaj Auto"], []),
    "BAJFINANCE": (["Bajaj Finance"], []),
    "BAJAJFINSV": (["Bajaj Finserv"], []),
    "BEL": (["Bharat Electronics"], ["BEL"]),
    "BHARTIARTL": (["Bharti Airtel", "Airtel"], []),
    "CIPLA": (["Cipla"], []),
    "COALINDIA": (["Coal India"], []),
    "DRREDDY": (["Dr Reddy's", "Dr. Reddy's", "Dr Reddys", "Dr Reddy"], []),
    "EICHERMOT": (["Eicher Motors", "Royal Enfield"], []),
    "ETERNAL": (["Eternal Ltd", "Zomato", "Blinkit"], []),
    "GRASIM": (["Grasim"], []),
    "HCLTECH": (["HCLTech", "HCL Tech", "HCL Technologies"], []),
    "HDFCBANK": (["HDFC Bank"], []),
    "HDFCLIFE": (["HDFC Life"], []),
    "HINDALCO": (["Hindalco"], []),
    "HINDUNILVR": (["Hindustan Unilever"], ["HUL"]),
    "ICICIBANK": (["ICICI Bank"], []),
    "ITC": (["ITC Ltd"], ["ITC"]),
    "INFY": (["Infosys"], []),
    # "Indigo" is a common word (Mood Indigo, Project Indigo, Indigo Paints): the airline's own
    # spelling is case-sensitive; plain "Indigo" only counts next to airline words.
    "INDIGO": (["InterGlobe Aviation", "Interglobe", "Indigo shares", "Indigo stock", "Indigo flight", "Indigo flights",
                "Indigo CEO", "Indigo airline", "Indigo airlines", "Indigo aircraft", "Indigo passenger", "Indigo passengers"],
               ["IndiGo", "INDIGO"]),
    "JSWSTEEL": (["JSW Steel"], []),
    "JIOFIN": (["Jio Financial", "Jio Finance"], []),
    "KOTAKBANK": (["Kotak Mahindra Bank", "Kotak Bank"], []),
    "LT": (["Larsen & Toubro", "Larsen and Toubro", "L&T"], []),
    "M&M": (["Mahindra & Mahindra", "Mahindra and Mahindra", "M&M"], []),
    "MARUTI": (["Maruti Suzuki", "Maruti"], []),
    "MAXHEALTH": (["Max Healthcare"], []),
    "NTPC": (["NTPC"], []),
    "NESTLEIND": (["Nestle India"], []),
    "ONGC": (["ONGC", "Oil and Natural Gas", "Oil & Natural Gas"], []),
    # "power grid" is also a generic phrase; only the corporate forms are case-insensitive.
    "POWERGRID": (["Power Grid Corp", "Power Grid Corporation", "PowerGrid", "POWERGRID"], ["Power Grid"]),
    "RELIANCE": (["Reliance Industries", "Mukesh Ambani"], ["RIL"]),
    "SBILIFE": (["SBI Life"], []),
    "SHRIRAMFIN": (["Shriram Finance"], []),
    "SBIN": (["State Bank of India"], ["SBI"]),
    "SUNPHARMA": (["Sun Pharma", "Sun Pharmaceutical"], []),
    "TCS": (["Tata Consultancy"], ["TCS"]),
    "TATACONSUM": (["Tata Consumer"], []),
    "TMPV": (["Tata Motors Passenger", "TMPV", "Tata Motors"], []),
    "TATASTEEL": (["Tata Steel"], []),
    "TECHM": (["Tech Mahindra"], []),
    "TITAN": (["Titan Company", "Titan"], []),
    "TRENT": (["Trent Ltd", "Trent shares", "Trent stock", "Westside", "Zudio"], []),
    "ULTRACEMCO": (["UltraTech", "Ultratech Cement"], []),
}

# Aliases that also match a longer, different company name; skip when followed by these words.
NEGATIVE_FOLLOW = {
    "SBIN": [r"SBI Life", r"SBI Card", r"SBI Mutual", r"SBI Funds", r"SBI General"],
    "RELIANCE": [r"Reliance Power", r"Reliance Infra", r"Reliance Capital", r"Reliance Home"],
    "TMPV": [r"Tata Motors CV", r"Tata Motors Commercial"],
    "INDIGO": [r"Indigo Paints"],
    # ITC Hotels has been a separately listed company since its demerger
    "ITC": [r"ITC Hotels"],
    # Railway Recruitment Board "NTPC" exams are unrelated to NTPC Ltd
    "NTPC": [r"RRB NTPC", r"Railway NTPC", r"NTPC (UG|Graduate|Undergraduate|CBT|exam|result|admit|answer key|recruitment|application)"],
}

# Lower confidence: alias is a brand or a person rather than the company name.
SOFT = {"Airtel", "Maruti", "Titan", "Royal Enfield", "Zomato", "Blinkit", "Westside", "Zudio",
        "Mukesh Ambani", "Tata Motors", "Interglobe", "Power Grid"}


def _compile():
    pats = []
    for sym, (ci, cs) in ALIASES.items():
        for a in ci:
            pats.append((sym, a, re.compile(r"(?<![\w&])" + re.escape(a) + r"(?![\w&])", re.IGNORECASE)))
        for a in cs:
            pats.append((sym, a, re.compile(r"(?<![\w&])" + re.escape(a) + r"(?![\w&])")))
    neg = {s: [re.compile(p, re.IGNORECASE) for p in ps] for s, ps in NEGATIVE_FOLLOW.items()}
    return pats, neg


_PATS, _NEG = _compile()


def match(text: str) -> List[Tuple[str, str, float]]:
    """Return [(symbol, alias, confidence)] found in text, best alias per symbol."""
    found: Dict[str, Tuple[str, float]] = {}
    for sym, alias, pat in _PATS:
        if not pat.search(text):
            continue
        if sym in _NEG and any(n.search(text) for n in _NEG[sym]):
            # e.g. "SBI Life" mentioned: only count SBIN if "SBI" also appears on its own elsewhere
            stripped = text
            for n in _NEG[sym]:
                stripped = n.sub(" ", stripped)
            if not pat.search(stripped):
                continue
        conf = 0.7 if alias in SOFT else 0.95
        if sym not in found or conf > found[sym][1]:
            found[sym] = (alias, conf)
    return [(s, a, c) for s, (a, c) in found.items()]


# Query used for the per-company news search (Google News RSS).
def search_query(symbol: str, name: str) -> str:
    primary = ALIASES.get(symbol, ([name], []))[0][0]
    return f'"{primary}"'
