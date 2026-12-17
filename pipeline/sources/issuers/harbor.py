from datetime import datetime
import html
import re

from .ids import identifiers, pct


def parse_harbor(text):
    """Harbor `harborcapital.com/etf/<TICKER>/`: the full holdings table is in the HTML, as role="row" divs of name [ticker], category,
    country (a flag image), CUSIP, shares, price, market value, % of net assets. The date is in the download link's file name."""
    as_of = datetime.strptime(re.search(r"_holdings_(\d{8})\.csv", text).group(1), "%Y%m%d").date()
    table = text[text.index("Daily Full Holdings (csv)"):]
    holdings = []
    for row in re.split(r'role="row"', table)[1:]:
        cells = [html.unescape(re.sub(r"<[^>]+>", "", c)).strip() for c in re.findall(r'role="(?:rowheader|cell)"[^>]*>(.*?)</div>', row, re.S)]
        if len(cells) != 8 or cells[0] in ("Total", "Total Net Assets"):
            continue
        name, ticker = re.fullmatch(r"(.*?)(?:\s*\[([^\]]*)\])?", cells[0], re.S).groups()
        ids = identifiers(cells[3]) if cells[1] == "EQUITY" else {}
        holdings.append({"name": name, "ticker": ticker or None, "asset_type": "Equity" if ids else "Other", "weight": pct(cells[7]), **ids})
    return {"as_of": as_of.isoformat(), "holdings": holdings}
