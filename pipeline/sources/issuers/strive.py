import csv
from datetime import datetime
import io
import re

from .ids import identifiers, pct


def parse_strive(text, page):
    """Strive `download-holdings?fund=<TICKER>`: % Of Net Assets, Name, Ticker, CUSIP. The file has no date, so it comes from the fund page
    (`Data as of MM/DD/YYYY. Holdings are subject to change.`). No country."""
    as_of = datetime.strptime(re.search(r"Data as of\s+(\d+/\d+/\d{4})\.\s*Holdings", page).group(1), "%m/%d/%Y").date()
    holdings = []
    for r in csv.DictReader(io.StringIO(text)):
        ids = identifiers(r["CUSIP"])
        holdings.append({"name": r["Name"], "ticker": r["Ticker"], "asset_type": "Equity" if ids else "Other",
                         "weight": pct(r["% Of Net Assets"]), **ids})
    return {"as_of": as_of.isoformat(), "holdings": holdings}
