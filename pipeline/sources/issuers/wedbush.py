import json
import re

from .ids import identifiers, pct


def parse_wedbush(text):
    """Wedbush `assets/feeds/feeds.php?fund=<TICKER>` (the JSON behind the fund page): `holdings.asof` and rows of [ticker, name, SEDOL,
    shares, market value, weight %]. Names end in the par value ("BROADCOM INC NPV", "AMAZON COM INC USD 0.01"), which is cut so they match
    other funds' names. Money market funds have 5-letter tickers ending XX. No country."""
    data = json.loads(text)["holdings"]
    holdings = []
    for ticker, name, code, _, _, weight in data["rows"]:
        ids = {} if re.fullmatch(r"[A-Z]{3}XX", ticker or "") else identifiers(code)
        holdings.append({"name": re.sub(r"\s+(NPV|[A-Z]{3}\s?[\d.]+)$", "", name), "ticker": ticker,
                         "asset_type": "Equity" if ids else "Other", "weight": pct(weight), **ids})
    return {"as_of": data["asof"], "holdings": holdings}
