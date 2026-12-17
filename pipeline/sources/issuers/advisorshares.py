import csv
from datetime import datetime
import io

from .ids import identifiers, pct


def parse_advisorshares(text):
    """AdvisorShares `AdvisorShares_<TICKER>_Holdings_File.csv`: the date is on the first row only. `Asset Group`: S / FS = US / foreign stock,
    TW = total return swap, MM = money market, CA = cash. Most of MSOS is swaps, which are not positions in the company. No country."""
    rows = list(csv.DictReader(io.StringIO(text)))
    holdings = []
    for r in rows:
        ids = identifiers(r["Security Number"]) if r["Asset Group"] in ("S", "FS") else {}
        holdings.append({"name": r["Security Description"], "ticker": r["Stock Ticker"] or None, "weight": pct(r["Portfolio Weight %"]),
                         "asset_type": "Equity" if ids else {"TW": "Swap", "MM": "Money Market", "CA": "Cash"}.get(r["Asset Group"], "Other"), **ids})
    return {"as_of": datetime.strptime(rows[0]["Date"], "%m/%d/%Y").date().isoformat(), "holdings": holdings}
