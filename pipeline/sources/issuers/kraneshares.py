import csv
import io
import re

from .ids import identifiers, pct


def parse_kraneshares(text):
    """KraneShares `csv/<MM_DD_YYYY>_<ticker>_holdings.csv`: a title row with `As of YYYY-MM-DD`, then Rank, Company Name, % of Net Assets,
    Ticker, Identifier (ISIN, CUSIP or SEDOL), Shares Held, Market Value($). Currencies, cash and private shares have no valid identifier,
    so they are not Equity. No country."""
    title, header, *rows = csv.reader(io.StringIO(text))
    holdings = []
    for row in rows:
        if not row:
            continue
        r = dict(zip(header, row))
        code = r["Identifier"].strip()
        ids = {"isin": code} if re.fullmatch(r"[A-Z]{2}[A-Z0-9]{9}\d", code) else identifiers(code)
        holdings.append({"name": r["Company Name"], "ticker": r["Ticker"] or None, "asset_type": "Equity" if ids else "Other",
                         "weight": pct(r["% of Net Assets"]), **ids})
    return {"as_of": re.search(r"\d{4}-\d\d-\d\d", title[1]).group(), "holdings": holdings}
