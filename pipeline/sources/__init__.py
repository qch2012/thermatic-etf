from typing import Protocol


class Source(Protocol):
    def history(self, ticker: str) -> dict:
        """first_trade_date (ISO), prices [{date, close, adjusted_close (or None), volume}]."""
        ...

    def profile(self, ticker: str) -> dict:
        """net_assets (USD or None), expense_ratio (fraction or None), assets_source; optional warnings list and top10 (holdings rows)."""
        ...

    def stock(self, symbol: str) -> dict:
        """currency, names (the source's names for it), prices [{date, adjusted_close}] over 2 years, candles [[date, open, high,
        low, close, volume]] over 5 years, adjusted for splits and dividends. Exchange rates: "JPY=X" is yen per USD. Only pipeline.beating uses it; the stub has none, since made-up prices can't pass its company-name check."""
        ...

    def dollar_volumes(self, symbols: list) -> dict:
        """symbol -> average USD traded a day over 3 months. Only pipeline.beating uses it; the stub has none."""
        ...

    def company(self, symbol: str) -> dict:
        """name, sector, industry, category (ETFs), description, earnings_date (ISO), earnings_estimated, eps_estimate, eps_currency, currency
        (each may be None), quarters [{end, eps, estimate}] and years [{year, revenue, profit}], oldest first. Only pipeline.info uses it;
        the stub has none."""
        ...


def create(name: str) -> Source:
    if name == "yahoo":
        from .yahoo import Yahoo
        return Yahoo()
    if name == "stub":
        from .stub import Stub
        return Stub()
    raise ValueError(f"Unknown data_source: {name}")
