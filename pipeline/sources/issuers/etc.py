import json
from datetime import datetime

from .ids import pct


def parse_etc(text):
    """Exchange Traded Concepts `cms.etc-webmaker.com/holdings/<id>` (the JSON behind its funds' pages: ROBO, THNQ, EMQQ, NUKZ): `date` and
    `finData` rows of ticker, description, figi, percent_of_nav. FIGI is not a CUSIP, ISIN or SEDOL, so no identifier is emitted.
    Cash is the only non-stock row (`Cash-USD`). No country."""
    data = json.loads(text)
    return {"as_of": datetime.strptime(data["date"], "%m/%d/%Y").date().isoformat(),
            "holdings": [{"name": r["description"], "ticker": r["ticker"], "weight": pct(r["percent_of_nav"]),
                          "asset_type": "Cash" if (r["ticker"] or "").upper().startswith("CASH") else "Equity"} for r in data["finData"]]}
