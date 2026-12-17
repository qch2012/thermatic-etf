import csv
from datetime import datetime
import io

from .ids import identifiers, pct


def parse_strategas(text):
    """Strategas `holding/download/<ticker>`: ETF, Ticker, Description, Date, CUSIP, SEDOL, Quantity, Weight (a percent). No country."""
    rows = list(csv.DictReader(io.StringIO(text)))
    holdings = []
    for r in rows:
        ids = {**identifiers(r["CUSIP"]), **identifiers(r["SEDOL"])}
        holdings.append({"name": r["Description"], "ticker": r["Ticker"] or None, "asset_type": "Equity" if ids else "Other",
                         "weight": pct(r["Weight"]), **ids})
    return {"as_of": datetime.strptime(rows[0]["Date"], "%m/%d/%Y").date().isoformat(), "holdings": holdings}
