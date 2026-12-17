import csv
from datetime import datetime
import io
import re

from .ids import identifiers


def parse_proshares(text):
    """ProShares `etfdata/ByFund/<TICKER>-psdlyhld.csv`: `AS OF MM/DD/YYYY`, then Security Ticker, Security Sedol, Security Description,
    Market Value... It gives no weights, so weight = market value / the file's total (which includes net other assets). No country."""
    as_of = datetime.strptime(re.search(r"AS OF (\S+?),", text).group(1), "%m/%d/%Y").date()
    rows = list(csv.DictReader(io.StringIO(text[text.index("Fund Ticker"):]), skipinitialspace=True))
    rows = [r for r in rows if r["Market Value"]]
    total = sum(float(r["Market Value"]) for r in rows)
    holdings = []
    for r in rows:
        ids = identifiers(r["Security Sedol"])
        holdings.append({"name": r["Security Description"], "ticker": r["Security Ticker"] or None, "asset_type": "Equity" if ids else "Other",
                         "weight": round(float(r["Market Value"]) / total, 8), **ids})
    return {"as_of": as_of.isoformat(), "holdings": holdings}
