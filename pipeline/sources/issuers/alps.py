import json


def parse_alps(text):
    """ALPS `_hcms/api/getData?api_url=.../Holding/<TICKER>/Full` (the JSON behind the fund page's full holdings table). `weight` is already a
    fraction; `holdingtype` names the asset class."""
    rows = json.loads(text)
    holdings = []
    for r in rows:
        stock = r["holdingtype"] == "Common Stock"
        ids = {k: r[k] for k in ("cusip", "sedol", "isin") if r[k]} if stock else {}
        holdings.append({"name": r["name"], "ticker": r["holdingsymbol"], "asset_type": "Equity" if stock else r["holdingtype"],
                         "weight": r["weight"], **ids, **({"location": r["clientcountry"]} if stock and r["clientcountry"] else {})})
    return {"as_of": rows[0]["asofdate"][:10], "holdings": holdings}
