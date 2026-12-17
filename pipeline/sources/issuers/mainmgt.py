import csv
from datetime import datetime
import io
import re

from .ids import pct, spreadsheet_code


def parse_mainmgt(text):
    """Main Management `etfs/download-mti.php` (TMAT): a title, `Fund Holdings Data as of MM/DD/YYYY`, a header, then Name, Security
    Identifier, Symbol, Net Assets %, Market Price, Shares Held, Market Value, Market Value %. `Net Assets %` is mislabelled (its values are
    over 100), so the weight is the last column. CUSIPs are spreadsheet-damaged. Names are cut at 16 characters. No country."""
    as_of = datetime.strptime(re.search(r"as of (\d+/\d+/\d{4})", text).group(1), "%m/%d/%Y").date()
    holdings = []
    for row in csv.reader(io.StringIO(text[text.index("Market Value %") + len("Market Value %"):])):
        if len(row) < 8:
            continue
        name, code, symbol = (cell.strip() for cell in row[:3])
        ids, security = spreadsheet_code(code, lengths=(9,)) if code != symbol else ({}, False)
        holdings.append({"name": name, "ticker": symbol, "asset_type": "Equity" if security else "Other", "weight": pct(row[-1]), **ids})
    return {"as_of": as_of.isoformat(), "holdings": holdings}
