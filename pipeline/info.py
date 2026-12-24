"""Company details beside the charts (SPEC 6.9): sector, description, next earnings and headlines of every symbol in
candles/index.json. Display only, never scored. Runs after pipeline.beating in stocks.yml. Run: python -m pipeline.info"""
import argparse
from datetime import date
import json
import logging
from pathlib import Path
import sys

import yaml

from .__main__ import ROOT, write_json
from .sources import create

MIN_FOUND = 0.5  # fewer symbols with details than this means Yahoo is failing: keep yesterday's files


def details(source, symbol, today):
    """One symbol's file. No headlines when only those fail."""
    info = source.company(symbol)
    if (info["earnings_date"] or "") < today:  # Yahoo keeps the last report's date until the next is known
        info.update(earnings_date=None, earnings_estimated=False, eps_estimate=None)
    try:
        info["news"] = source.news(symbol)
    except Exception as error:
        logging.info("%s: no news: %s", symbol, error)
        info["news"] = []
    return {"symbol": symbol, "as_of": today, **info}


def build(source, symbols, folder, today):
    """Writes the files; returns how many."""
    found = 0
    for i, symbol in enumerate(symbols, 1):
        try:
            write_json(folder / f"{symbol}.json", details(source, symbol, today), compact=True)
            found += 1
        except Exception as error:  # no details for this one
            logging.info("%s: %s", symbol, error)
        if i % 200 == 0:
            logging.warning("%d of %d done, %d with details", i, len(symbols), found)
    return found


def main():
    parser = argparse.ArgumentParser(description="Fetch company details for the Charts tab")
    parser.add_argument("--data", type=Path, default=ROOT / "site/data")
    parser.add_argument("--symbols", nargs="*", help="only these, for a quick check")
    args = parser.parse_args()
    charts = json.loads((args.data / "candles/index.json").read_text())["stocks"]
    symbols = args.symbols or list(dict.fromkeys(c["symbol"] for c in charts))
    source = create(yaml.safe_load((ROOT / "config/settings.yaml").read_text())["data_source"])
    found = build(source, symbols, args.data / "info", date.today().isoformat())
    print(f"{found} of {len(symbols)} symbols with details")
    if found < MIN_FOUND * len(symbols):
        sys.exit("Not publishing: too few details")


if __name__ == "__main__":
    main()
