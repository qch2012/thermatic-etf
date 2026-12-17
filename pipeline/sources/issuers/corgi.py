import json
import re

from .ids import identifiers, pct


def parse_corgi(text):
    """Corgi `corgiinvest.com/<ticker>`: the page embeds one JSON object per holding (security_name, security_cusip, security_ticker,
    weight_pct, as_of_date), some of them twice. `position_date` is the next trade date. No country."""
    rows = {}
    for match in re.findall(r'\{"canonical_fund_id":[^{}]*"security_name"[^{}]*\}', text):
        r = json.loads(match)
        rows[r["security_cusip"], r["security_name"]] = r
    rows = list(rows.values())
    holdings = []
    for r in rows:
        ids = identifiers(r["security_cusip"])
        holdings.append({"name": r["security_name"], "ticker": r["security_ticker"], "asset_type": "Equity" if ids else "Other",
                         "weight": pct(r["weight_pct"]), **ids})
    return {"as_of": rows[0]["as_of_date"], "holdings": holdings}
