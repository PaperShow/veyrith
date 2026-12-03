from .base import DataProvider
from .yfinance_provider import YFinanceProvider

PROVIDERS = {"yfinance": YFinanceProvider}


def get_provider(name: str) -> DataProvider:
    try:
        return PROVIDERS[name]()
    except KeyError:
        raise SystemExit(f"Unknown provider '{name}'. Available: {', '.join(PROVIDERS)}")
