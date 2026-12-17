import json
import re


def parse_bitwise(text):
    """Bitwise `bitqetf.com`: the page embeds its holdings as escaped JSON, `"holdings":{"asOfDate":...,"basket":[{name, ticker, weight}]}`.
    `weight` is already a fraction. The basket lists stocks only and has no identifiers or country."""
    escaped = re.search(r'\\"holdings\\":(\{\\"asOfDate\\":.*?\]\})', text, re.S).group(1)
    data = json.loads(json.loads(f'"{escaped}"'))
    return {"as_of": data["asOfDate"], "holdings": [{"name": r["name"], "ticker": r["ticker"], "asset_type": "Equity", "weight": r["weight"]}
                                                    for r in data["basket"]]}
