"""Headline categories (keyword rules) and sentiment (FinBERT)."""
from __future__ import annotations

import logging
import re
from typing import Dict, List, Optional, Tuple

log = logging.getLogger(__name__)

# Ordered: first match wins.
CATEGORIES: List[Tuple[str, re.Pattern]] = [
    ("results", re.compile(r"\bQ[1-4]\b|quarter(ly)? results|\bresults?\b|earnings|net profit|\bPAT\b|EBITDA|revenue (rises|falls|grows|jumps|declines)|profit (rises|falls|jumps|drops|surges|declines)", re.I)),
    ("dividend", re.compile(r"dividend|bonus issue|stock split|buyback|record date", re.I)),
    ("rating", re.compile(r"target price|price target|\bupgrade|\bdowngrade|rating|\bbuy call|\bsell call|brokerages?|outperform|underperform|overweight|underweight", re.I)),
    ("order", re.compile(r"\border(s)? (win|worth|from|of)|bags? (order|contract)|contract (win|worth|from)|wins? .*(order|contract)|\bLoI\b", re.I)),
    ("deal", re.compile(r"acqui|merger|\bstake\b|demerg|joint venture|\bJV\b|takeover|block deal|bulk deal", re.I)),
    ("fundraise", re.compile(r"\bQIP\b|fund ?rais|rights issue|\bNCD|bond issue|preferential (issue|allotment)", re.I)),
    ("management", re.compile(r"\bCEO\b|\bMD\b|\bCFO\b|chairman|resign|appoint|steps down|board meeting", re.I)),
    ("regulatory", re.compile(r"\bSEBI\b|\bRBI\b|penalt|fine[ds]?\b|probe|raid|\bED\b|show.?cause|tax demand|\bGST\b notice|court|\bNCLT\b|ban\b", re.I)),
    ("pledge", re.compile(r"pledge|promoter (sells|buys|stake)|shareholding", re.I)),
]


def categorise(title: str) -> str:
    for name, pat in CATEGORIES:
        if pat.search(title):
            return name
    return "other"


class Sentiment:
    """FinBERT (ProsusAI/finbert) on CPU. score = P(positive) − P(negative)."""

    MODEL = "ProsusAI/finbert"

    def __init__(self):
        self._pipe = None

    def _load(self):
        if self._pipe is None:
            from transformers import pipeline  # heavy import, only when needed
            self._pipe = pipeline("text-classification", model=self.MODEL, top_k=None, truncation=True)
        return self._pipe

    def score(self, titles: List[str], batch_size: int = 32) -> List[Dict[str, float]]:
        if not titles:
            return []
        pipe = self._load()
        out = []
        for i in range(0, len(titles), batch_size):
            for probs in pipe(titles[i:i + batch_size]):
                p = {d["label"].lower(): float(d["score"]) for d in probs}
                label = max(p, key=p.get)
                out.append({
                    "score": round(p.get("positive", 0) - p.get("negative", 0), 4),
                    "label": label,
                    "confidence": round(p[label], 4),
                })
        return out


def sentiment_or_none(s: Optional[Sentiment], titles: List[str]) -> List[Optional[Dict[str, float]]]:
    if s is None:
        return [None] * len(titles)
    try:
        return s.score(titles)
    except Exception as e:
        log.warning("sentiment failed (%s); storing items without scores", e)
        return [None] * len(titles)
