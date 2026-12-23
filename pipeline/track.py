"""Each theme's "Leading 10" and the monthly track record (SPEC 6.8). On the first run of a month both 10-stock lists are saved and
never edited; every run then updates what they returned since. Display only, never scored.
Runs after pipeline.beating and reads its file. Run: python -m pipeline.track"""
import argparse
from bisect import bisect_right
from datetime import date, datetime, timezone
import json
import logging
from pathlib import Path
import sys

import yaml

from .__main__ import ROOT, write_json
from .beating import MAX_STALE_DAYS, MIN_PRICED, PERIODS, Prices, after_break, in_usd, pool, reference_funds, top_funds
from .sources import create

LEAD_PERIOD, SIZE = "6m", 10  # the period of the monthly saved picks: the rule that was tested. The site shows the list for every period
# Only a fund's largest companies can lead: with 50 the same rule did worse than holding everything in Aerospace & defense.
# ponytail: beating.json keeps 10 leaders per fund out of its 50 largest, so a fund can run out early (1 theme of 37 on 2026-12-21).
LEAD_POOL = 30


def leading(funds, results, rows_of, period=LEAD_PERIOD):
    """The stock furthest ahead of each fund over the period, one fund after the other in rank order, skipping stocks already picked,
    until there are 10. `funds`: tickers, best first. `results`: beating.json funds. `held`: how many of the funds hold it.
    `always`: ahead of that fund in every period; a period either is too young for counts as not ahead."""
    weights = {t: {c[0]: c[3] for c in pool(rows_of[t], None)} for t in funds}
    queues = {}
    for t in funds:
        now = (results.get(t) or {}).get("periods", {}).get(period)
        if now:
            largest = {name: company for company, name, _, _ in pool(rows_of[t], LEAD_POOL)}
            queues[t] = [(s, largest[s["name"]], s["return"] - now["fund"]) for s in now["top"] if s["name"] in largest]
    out = []
    while len(out) < SIZE and any(queues.values()):
        for t, queue in queues.items():
            while queue and any(x["ticker"] == queue[0][0]["ticker"] for x in out):
                queue.pop(0)
            if queue and len(out) < SIZE:
                s, company, lead = queue.pop(0)
                out.append({"name": s["name"], "ticker": s["ticker"], "from": t, "lead": round(lead, 4),
                            "held": sum(company in weights[f] for f in funds),
                            "always": all(g is not None and g > 0 for g in s["gaps"]), "company": company})
    return out, [t for t in funds if t not in queues]


def common(full):
    """Companies in 2+ of the funds by average weight, a fund without one counting as 0; a single fund's own largest. As commonHoldings()
    in site/stocks.js. `full`: ticker -> full holdings rows."""
    companies = {}
    for rows in full.values():
        for company, name, _, weight in pool(rows, None):
            entry = companies.setdefault(company, [company, name, 0, 0.0])
            entry[2] += 1
            entry[3] += weight / len(full)
    return sorted((c for c in companies.values() if c[2] >= min(2, len(full))), key=lambda c: (-c[3], -c[2], c[1]))


def period_return(prices, start, end):
    """Last close on or before `end` over the one on or before `start`. None when it wasn't trading at the start. A stock that stopped
    trading later keeps its last price."""
    days = [p["date"] for p in prices]
    i, j = bisect_right(days, start) - 1, bisect_right(days, end) - 1
    if i < 0 or (date.fromisoformat(start) - date.fromisoformat(days[i])).days > MAX_STALE_DAYS:
        return None
    return round(prices[j]["adjusted_close"] / prices[i]["adjusted_close"] - 1, 6)


def update(months, days, stock, fund):
    """Fill in the returns of every month still open, in place. A month runs from the first close after its picks were made (they use
    that day's close, so nobody could buy at it) to the first close after the next picks. `stock` / `fund`: symbol -> USD prices.
    A price that can't be fetched leaves the return from the last run. Returns (priced, wanted)."""
    priced = wanted = 0
    for m in months:
        m["start"] = m["start"] or next((d for d in days if d > m["date"]), None)
    for m, following in zip(months, [*months[1:], None]):
        end = (following and following["start"]) or days[-1]
        if m["closed"] or not m["start"] or end <= m["start"]:
            continue
        for theme in m["themes"].values():
            for entries, series in ((theme["leading"], stock), (theme["common"], stock), (theme["funds"], fund)):
                for entry in entries:
                    wanted += 1
                    prices = series(entry["ticker"])
                    value = period_return(prices, m["start"], end) if prices else None
                    if value is not None:
                        entry["return"] = value
                        priced += 1
        m["end"], m["closed"] = end, bool(following and following["start"])
    return priced, wanted


def cached(fetch):
    """fetch(symbol), once per symbol; None when it fails, so one bad symbol never stops the run."""
    known = {}

    def get(symbol):
        if symbol not in known:
            try:
                known[symbol] = fetch(symbol)
            except Exception as error:
                logging.warning("%s: %s", symbol, error)
                known[symbol] = None
        return known[symbol]
    return get


def main():
    parser = argparse.ArgumentParser(description="Save each month's 10-stock lists and track their returns")
    parser.add_argument("--data", type=Path, default=ROOT / "site/data")
    parser.add_argument("--output", type=Path, help="default: <data>/track.json")
    args = parser.parse_args()
    path = args.data / "track.json"
    months = json.loads(path.read_text())["months"] if path.exists() else []
    results = json.loads((args.data / "beating.json").read_text())["funds"]
    themes, rows_of, full = {}, {}, {}
    screen = json.loads((args.data / "screen.json").read_text())
    sectors = reference_funds(screen)
    for f in sorted(top_funds(screen["funds"]) + sectors, key=lambda f: f["rank"]):
        t, file = f["ticker"], args.data / "holdings" / f"{f['ticker']}.json"
        themes.setdefault(f["theme"], []).append(t)
        if file.exists():
            full[t] = json.loads(file.read_text())["holdings"]
        rows_of[t] = full.get(t) or f.get("partial_holdings") or []
    settings = yaml.safe_load((ROOT / "config/settings.yaml").read_text())
    overrides = yaml.safe_load((ROOT / "config/stock_symbols.yaml").read_text())["symbols"] or []
    source = create(settings["data_source"])
    prices = Prices(source, {o["name"]: o["yahoo"] for o in overrides})
    as_of = max(r["as_of"] for r in results.values())
    now = {}
    for theme, funds in themes.items():
        whole = {t: full[t] for t in funds if t in full}
        now[theme] = {"funds": funds, "periods": {}}
        for period in PERIODS:
            stocks, left = leading(funds, results, rows_of, period)
            for s in stocks:
                company = s.pop("company")
                s["average"] = round(sum(c[3] for rows in whole.values() for c in pool(rows, None) if c[0] == company) / len(whole), 6) if whole else None
            now[theme]["periods"][period] = {"left": left, "stocks": stocks}

    if not months or months[-1]["date"][:7] < as_of[:7]:
        found = cached(lambda company: prices.find([h for rows in rows_of.values() for h in rows if h.get("company") == company]))
        saved = {}
        for theme, funds in themes.items():
            if theme in {f["theme"] for f in sectors}:  # shown for comparison, not tracked
                continue
            picks = []
            for company, name, _, _ in common({t: full[t] for t in funds if t in full}):
                if len(picks) == SIZE:
                    break
                if found(company):  # one Yahoo can't price can't be tracked: the next largest takes its place
                    picks.append({"name": name, "ticker": found(company)[0], "return": None})
            saved[theme] = {"leading": [{"name": s["name"], "ticker": s["ticker"], "return": None} for s in now[theme]["periods"][LEAD_PERIOD]["stocks"]],
                            "common": picks, "funds": [{"ticker": t, "return": None} for t in funds]}
        months.append({"date": as_of, "start": None, "end": None, "closed": False, "themes": saved})

    def stock(symbol):
        data = source.stock(symbol)
        return in_usd(after_break(data["prices"]), prices.rate(data["currency"]))

    closes = lambda ticker: [p for p in source.history(ticker)["prices"] if p["adjusted_close"] is not None]
    priced, wanted = update(months, [p["date"] for p in closes(settings["benchmark"])], cached(stock), cached(closes))
    print(f"{len(months)} months, {priced} of {wanted} returns updated")
    if priced < MIN_PRICED * wanted:
        sys.exit("Not publishing: too few prices")
    write_json(args.output or path, {"generated_at": datetime.now(timezone.utc).isoformat(), "as_of": as_of, "now": now, "months": months}, compact=True)


if __name__ == "__main__":
    main()
