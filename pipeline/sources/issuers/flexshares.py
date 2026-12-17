import csv
from datetime import datetime
import html
import io

from .ids import identifiers, pct


def parse_flexshares(text):
    """FlexShares / Northern Trust `<ticker>-holdings.csv`: CUSIP, ISIN, SEDOL, Name, Ticker, Fund Weight %, Country. Cash and derivatives
    have no identifiers. Names carry a share description ("... COMMON STOCK CAD 0"), which is cut."""
    rows = list(csv.DictReader(io.StringIO(text)))
    holdings = []
    for r in rows:
        ids = {**identifiers(r["CUSIP"]), **identifiers(r["SEDOL"]), **({"isin": r["ISIN"]} if r["ISIN"] else {})}
        stock = bool(ids) and not r["Sector Type"].startswith("Cash")
        holdings.append({"name": html.unescape(r["Name"]).split(" COMMON STOCK")[0], "ticker": r["Ticker"] or None, "asset_type": "Equity" if stock else "Other",
                         "weight": pct(r["Fund Weight %"]), **({**ids, "location": r["Country"]} if stock else {})})
    return {"as_of": datetime.strptime(rows[0]["Date"], "%m/%d/%Y").date().isoformat(), "holdings": holdings}
