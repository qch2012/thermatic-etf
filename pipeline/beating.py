"""Holdings that beat their fund (SPEC 6.8): for each theme's top funds, the large holdings with the biggest lead over the
fund per period. Dividend-adjusted, in USD. Display only, never scored. Its own daily job (.github/workflows/stocks.yml),
because one price call per stock would not fit in the refresh. Run: python -m pipeline.beating"""
import argparse
from bisect import bisect_right
from collections import Counter
from datetime import date, datetime, timedelta, timezone
import json
import logging
from pathlib import Path
import re
import sys

import yaml

from .__main__ import ROOT, trend, write_json
from .holdings import normalize
from .sources import create
from .sources.directory import URL, parse
from .sources.http import Session

FUNDS_PER_THEME, POOL, SHOWN = 5, 50, 10
CHART_POOL = 30  # charted per eligible fund outside the top 5 (those: POOL, priced anyway); shared top 10s rarely go deeper
PERIODS = ("1m", "3m", "6m", "ytd", "1y")
STEADY = 4  # periods ahead, of the five, to be listed under "All time frames"
MIN_PRICED = 0.5  # fewer stocks priced than this means Yahoo is failing: keep yesterday's file
BREAK = 5  # a price 5x higher or lower the next day is a data error (unadjusted share consolidation, pence/pounds switch), not a return
GENERIC_WORDS = {"group", "holding", "holdings", "technologies", "technology", "international", "intl", "energy", "systems",
                 "industries", "global", "china", "american", "resources", "and", "of"}
MIN_CHART_VOLUME = 20e6  # USD a day: an ETF outside the screen gets a chart from here up
# Leveraged and inverse funds reset daily, so a long-term chart misleads. "Ultra Short" and "Short Term" bond funds are neither.
LEVERAGED = re.compile(r"\b\d+(\.\d+)?x\b|\bultra(?![- ]short\b|short (fixed|bond|income|duration))|leverag|inverse|\bbull\b|\bbear\b"
                       r"|(?<!ultra[- ])\bshort\b(?![- ]*(term|duration|maturity|dur|treasury|bond|income|muni|tax|govern|corporate|high|inter))", re.I)
MAX_STALE_DAYS = 10  # a stock with no close this recent is suspended or delisted

# Exchange code at the end of an issuer's ticker -> Yahoo suffixes to try. Issuers mix Bloomberg codes ("SS" = Stockholm) with
# Yahoo's own ("SS" = Shanghai), so some have several; the company name decides (same_company).
EXCHANGES = {
    "AU": ".AX", "AX": ".AX", "JP": ".T", "JT": ".T", "T": ".T", "HK": ".HK", "KS": ".KS .KQ", "KQ": ".KQ .KS", "TT": ".TW .TWO",
    "TW": ".TW .TWO", "TWO": ".TWO", "C1": ".SS", "C2": ".SZ", "CH": ".SS .SZ", "SZ": ".SZ", "LN": ".L", "L": ".L", "LI": ".IL",
    "FP": ".PA", "PA": ".PA", "GR": ".DE", "GY": ".DE", "DE": ".DE", "SS": ".ST .SS", "ST": ".ST", "SW": ".SW", "SE": ".SW",
    "NO": ".OL", "OL": ".OL", "IM": ".MI", "MI": ".MI", "NA": ".AS", "AS": ".AS", "BZ": ".SA", "SA": ".SA", "IJ": ".JK",
    "PW": ".WA", "SM": ".MC", "MC": ".MC", "FH": ".HE", "HE": ".HE", "SP": ".SI", "SI": ".SI", "MK": ".KL", "IT": ".TA", "TA": ".TA",
    "CN": ".TO .V .NE", "CT": ".TO", "TO": ".TO", "V": ".V", "DC": ".CO", "CO": ".CO", "PM": ".PS", "TI": ".IS", "IS": ".NS .IS",
    "E": ".IS", "IN": ".NS .BO", "NS": ".NS", "BB": ".BR", "BR": ".BR", "AB": ".SR", "SJ": ".JO", "CP": ".PR", "TB": ".BK",
    "NZ": ".NZ", "AV": ".VI", "PL": ".LS", "ID": ".IR", "MM": ".MX", "GA": ".AT"}
COUNTRIES = {
    "australia": ".AX", "austria": ".VI", "belgium": ".BR", "brazil": ".SA", "canada": ".TO .V", "china": ".HK .SS .SZ", "denmark": ".CO",
    "finland": ".HE", "france": ".PA", "germany": ".DE", "greece": ".AT", "hong kong": ".HK", "india": ".NS .BO", "indonesia": ".JK",
    "israel": ".TA", "italy": ".MI", "japan": ".T", "korea (south)": ".KS .KQ", "south korea": ".KS .KQ", "malaysia": ".KL",
    "mexico": ".MX", "netherlands": ".AS", "new zealand": ".NZ", "norway": ".OL", "poland": ".WA", "portugal": ".LS",
    "saudi arabia": ".SR", "singapore": ".SI", "south africa": ".JO", "spain": ".MC", "sweden": ".ST", "switzerland": ".SW",
    "taiwan": ".TW .TWO", "thailand": ".BK", "turkey": ".IS", "united kingdom": ".L"}
MINOR_UNITS = {"GBp": "GBP", "GBX": "GBP", "ZAc": "ZAR", "ILA": "ILS"}  # pence, cents: a fixed ratio, so returns are the same


def yahoo_symbols(ticker, location=None):
    """Yahoo symbols an issuer's ticker could mean, likeliest first. Guesses only: the caller checks each one's company name."""
    ticker = (ticker or "").strip().upper()
    match = re.fullmatch(r"(.+?)[ .]([A-Z][A-Z0-9]{0,2})", ticker)
    base, code = match.groups() if match else (ticker, None)
    if code and code not in EXCHANGES and not re.fullmatch(r"U[A-Z]", code):
        base, code = (f"{base}-{code}", None) if len(code) == 1 else (ticker, None)  # share class: "MOG.A"
    base = re.sub(r"[/. ]+", "-", base.rstrip("/*."))
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9&-]*", base):
        return []
    local = COUNTRIES.get((location or "").lower(), "").split()
    if code in EXCHANGES:
        suffixes = EXCHANGES[code].split()
    elif code:
        suffixes = [""]
    elif re.fullmatch(r"\d{3}[A-Z]", base):
        suffixes = [".T"]
    elif base.isdigit():
        by_length = {4: [".TW", ".TWO", ".T", ".HK"], 6: [".SS"] if base[0] == "6" else [".SZ", ".KS", ".KQ"]}
        suffixes = local + by_length.get(len(base), [".HK"])
    else:
        suffixes = ["", *local]
    out = []
    for suffix in suffixes:
        out.append((base.zfill(4) if suffix == ".HK" else base) + suffix)
        if suffix in (".ST", ".CO") and re.fullmatch(r"[A-Z]{2,}[AB]", base):  # "HEXAB SS" is HEXA-B.ST
            out.append(f"{base[:-1]}-{base[-1]}{suffix}")
    return list(dict.fromkeys(out))


def same_company(a, b):
    """Do two spellings name one company? The first distinctive word agrees, two words agree, or they differ only in spacing."""
    def words(name):
        all_words = normalize(name).split()
        return [w for w in all_words if w not in GENERIC_WORDS and w != "the"] or all_words
    x, y = words(a), words(b)
    if not x or not y:
        return False
    alike = lambda p, q: p == q or (min(len(p), len(q)) >= 4 and (p.startswith(q) or q.startswith(p)))
    return alike(x[0], y[0]) or len(set(x) & set(y)) >= 2 or alike("".join(x), "".join(y))


def top_funds(funds):
    """Each theme's best eligible funds by score rank."""
    return [f for f in funds if f["status"] == "Eligible" and f["rank"] <= FUNDS_PER_THEME]


def reference_funds(screen):
    """The defensive sector funds as one-fund themes named by their ticker, so they get the same lists and chart. Never scored or tracked.
    `pool`: only the 30 largest, so the 10 best kept per fund all count for its "Leading 10" (XLV had 6 with 50)."""
    return [{"ticker": r["ticker"], "theme": r["ticker"], "status": "Eligible", "rank": 1, "pool": CHART_POOL} for r in screen.get("reference") or []]


def pool(rows, size=POOL):
    """A fund's largest companies (all with size None), listings and share classes of one company summed: [(company, name, ticker, weight)]."""
    companies = {}
    for h in sorted((h for h in rows if h.get("company") and (h["weight"] or 0) > 0), key=lambda h: -h["weight"]):
        entry = companies.setdefault(h["company"], [h["company"], h["name"], h.get("ticker"), 0.0])
        entry[3] += h["weight"]
    return sorted(companies.values(), key=lambda c: -c[3])[:size]


def after_break(prices):
    """The prices since the last BREAK, so longer periods show no return rather than a wrong one.
    ponytail: misses unadjusted splits under 5x; comparing with a second source would catch those."""
    start = 0
    for i in range(1, len(prices)):
        if not 1 / BREAK < prices[i]["adjusted_close"] / prices[i - 1]["adjusted_close"] < BREAK:
            start = i
    return prices[start:]


def in_usd(prices, rates):
    """Prices times the USD value of the currency that day, or on the last day before it. `rates`: currency per USD; None = USD."""
    if rates is None:
        return prices
    days = [r["date"] for r in rates]
    out = []
    for p in prices:
        i = bisect_right(days, p["date"]) - 1
        if i >= 0:
            out.append({"date": p["date"], "adjusted_close": p["adjusted_close"] / rates[i]["adjusted_close"]})
    return out


def returns_to(prices, end):
    """trend() measured to `end`, the fund's last day, so stock and fund cover the same dates. None if the stock stopped trading."""
    kept = [p for p in prices if p["date"] <= end]
    if not kept or (date.fromisoformat(end) - date.fromisoformat(kept[-1]["date"])).days > MAX_STALE_DAYS:
        return None
    return trend(kept + [{"date": end, "adjusted_close": kept[-1]["adjusted_close"]}])


class Prices:
    """USD price series by company, each fetched once. With `folder`, each company's candle file (SPEC 6.9) is written there on the
    way, from the same call, and listed in `charts`."""

    def __init__(self, source, overrides, folder=None):
        self.source, self.overrides, self.rates, self.folder, self.charts = source, overrides, {}, folder, []

    def save_candles(self, rows, symbol, data):
        candles = data["candles"]
        for i in range(len(candles) - 1, 0, -1):  # as after_break: only the candles after a data error
            if not 1 / BREAK < candles[i][4] / candles[i - 1][4] < BREAK:
                candles = candles[i:]
                break
        if candles:
            name = rows[0]["name"]
            rounded = [[day, *(float(f"{v:.6g}") for v in ohlc), volume] for day, *ohlc, volume in candles]
            write_json(self.folder / f"{symbol}.json", {"symbol": symbol, "name": name, "currency": data["currency"], "candles": rounded}, compact=True)
            last, before = rounded[-1][4], rounded[-2][4] if len(rounded) > 1 else None
            self.charts.append({"company": rows[0]["company"], "symbol": symbol, "name": name, "currency": data["currency"], "date": rounded[-1][0],
                                "last": last, "change": round(last / before - 1, 5) if before else None})  # for the watchlist

    def rate(self, currency):
        currency = MINOR_UNITS.get(currency, currency)
        if currency == "USD":
            return None
        if currency not in self.rates:
            self.rates[currency] = self.source.stock(f"{currency}=X")["prices"]
        if not self.rates[currency]:
            raise ValueError(f"no exchange rate for {currency}")
        return self.rates[currency]

    def find(self, rows):
        """(Yahoo symbol, USD prices) for one company's holdings rows, or None. The listing most funds hold is tried first."""
        names = list(dict.fromkeys(h["name"] for h in rows))
        location = next((h["location"] for h in rows if h.get("location")), None)
        tickers = [t for t, _ in Counter(h["ticker"] for h in rows if h.get("ticker")).most_common()]
        fixed = [self.overrides[n] for n in names if n in self.overrides][:1]  # by name: "DG" is Vinci in Paris, Dollar General in the US
        for symbol in fixed or dict.fromkeys(s for t in tickers for s in yahoo_symbols(t, location)):
            try:
                data = self.source.stock(symbol)
                if data["prices"] and (fixed or any(same_company(n, m) for n in names for m in data["names"])):
                    if self.folder:
                        self.save_candles(rows, symbol, data)
                    return symbol, in_usd(after_break(data["prices"]), self.rate(data["currency"]))
            except Exception as error:  # one listing failing never stops the run; MIN_PRICED catches an outage
                logging.info("%s: %s", symbol, error)
        return None


def chart_files(funds, lists, found, days):
    """Theme -> {dates, stocks: [{company, ticker, closes}]}: one year of USD closes for the 10-stock charts. `lists`: ticker -> pool().
    `days`: the funds' trading days; a stock that didn't trade on one keeps its last close. `closes` ends on the last date, so a
    younger stock has fewer. Suspended stocks are left out, as in returns_to."""
    if not days:
        return {}
    last = date.fromisoformat(days[-1])
    days = days[max(0, bisect_right(days, (last - timedelta(days=366)).isoformat()) - 1):]
    themes = {}
    for f in funds:
        themes.setdefault(f["theme"], {}).update({c[0]: None for c in lists[f["ticker"]] if found[c[0]]})
    out = {}
    for theme, companies in themes.items():
        stocks = []
        for company in companies:
            symbol, series = found[company]
            dates = [p["date"] for p in series]
            at = [i - 1 for i in (bisect_right(dates, d) for d in days) if i]
            if at and (last - date.fromisoformat(dates[at[-1]])).days <= MAX_STALE_DAYS:
                stocks.append({"company": company, "ticker": symbol, "closes": [float(f"{series[i]['adjusted_close']:.5g}") for i in at]})
        out[theme] = {"dates": days, "stocks": stocks}
    return out


def steady(stocks):
    """Stocks ahead of their fund in all five periods, then in four, each group by average gap: {count, top}. A period the stock or
    fund is too young for counts as not ahead and is left out of the average."""
    ranked = []
    for s in stocks:
        known = [g for g in s["gaps"] if g is not None]
        ahead = sum(g > 0 for g in known)
        if ahead >= STEADY:
            ranked.append((-ahead, -sum(known) / len(known), s["name"], s))
    ranked.sort(key=lambda r: r[:3])
    return {"count": len(ranked), "top": [{**s, "average": round(-average, 4)} for _, average, _, s in ranked[:SHOWN]]}


def price_rest(funds, rows_of, prices, done):
    """Candle files for the other companies eligible funds hold, so any stock in the search has a chart. `done`: companies already tried."""
    rest = {}
    for f in funds:
        for h in rows_of.get(f["ticker"]) or []:
            if h.get("company") and (h["weight"] or 0) > 0 and h["company"] not in done:
                rest.setdefault(h["company"], []).append(h)
    for i, rows in enumerate(rest.values(), 1):
        prices.find(rows)
        if i % 200 == 0:
            logging.warning("%d of %d other charts done", i, len(rest))


def price_etfs(names, prices):
    """Candle files for the site's own ETFs. `names`: ticker -> name."""
    for ticker, name in names.items():
        try:
            data, count = prices.source.stock(ticker), len(prices.charts)
            prices.save_candles([{"name": name, "company": None}], ticker, data)
            for chart in prices.charts[count:]:
                chart["etf"] = True
        except Exception as error:  # no chart for this one
            logging.warning("%s: %s", ticker, error)


def liquid_etfs(listed, volumes, keep):
    """SPEC 6.9: the US-listed ETFs that get a chart without being screened, ticker -> name. `listed`: the Nasdaq directory;
    `volumes`: ticker -> USD a day; `keep`: charted whatever they trade."""
    return {f["ticker"]: f["name"] for f in listed
            if f["ticker"] in keep or volumes.get(f["ticker"], 0) >= MIN_CHART_VOLUME and not LEVERAGED.search(f["name"])}


def build(funds, rows_of, source, overrides, prices=None):
    """funds: screen.json funds. rows_of: ticker -> holdings rows. Returns beating.json without its timestamp, plus `charts` (chart_files)
    and `companies` (those looked up)."""
    eligible = [f for f in funds if f["status"] == "Eligible" and rows_of.get(f["ticker"])]
    chosen = [f for f in top_funds(funds) if rows_of.get(f["ticker"])]
    pools = {f["ticker"]: pool(rows_of[f["ticker"]], f.get("pool", POOL)) for f in chosen}
    lists = {f["ticker"]: pools.get(f["ticker"]) or pool(rows_of[f["ticker"]], CHART_POOL) for f in eligible}
    wanted = {c[0]: [] for p in lists.values() for c in p}
    ranked = {c[0] for p in pools.values() for c in p}  # priced from the top funds' rows only, as pipeline.track does, so both pick one listing
    for f in eligible:
        for h in rows_of[f["ticker"]]:
            if h.get("company") in wanted and (f["ticker"] in pools or h["company"] not in ranked):
                wanted[h["company"]].append(h)
    prices = prices or Prices(source, overrides)
    found = {}
    for i, (company, rows) in enumerate(wanted.items(), 1):
        found[company] = prices.find(rows)
        if i % 200 == 0:
            logging.warning("%d of %d stocks done", i, len(wanted))
    out, cache, days = {}, {}, set()
    for f in chosen:
        ticker = f["ticker"]
        try:  # fetched again here, so fund and stocks come from the same moment
            history = [p for p in source.history(ticker)["prices"] if p["adjusted_close"] is not None]
            end, own = history[-1]["date"], trend(history)
        except Exception as error:
            logging.warning("%s: %s", ticker, error)
            continue
        days.update(p["date"] for p in history)
        measured = []
        for company, name, _, weight in pools[ticker]:
            if not found[company]:
                continue
            symbol, series = found[company]
            if (company, end) not in cache:
                cache[company, end] = returns_to(series, end)
            result = cache[company, end]
            if result:
                gaps = [None if result[p] is None or own[p] is None else round(result[p] - own[p], 4) for p in PERIODS]
                measured.append((result, {"name": name, "ticker": symbol, "weight": round(weight, 6), "gaps": gaps}))
        periods = {}
        for period in PERIODS:
            if own[period] is None:
                continue
            stocks = [{**s, "return": round(result[period], 6)} for result, s in measured if result[period] is not None]
            ahead = sorted((s for s in stocks if s["return"] > own[period]), key=lambda s: (-s["return"], s["name"]))
            periods[period] = {"fund": round(own[period], 6), "priced": len(stocks), "ahead": len(ahead), "top": ahead[:SHOWN]}
        out[ticker] = {"as_of": end, "pool": len(pools[ticker]), "partial": bool(f.get("partial_holdings")), "periods": periods,
                       "steady": steady([s for _, s in measured])}
    unpriced = sorted(({"name": rows[0]["name"], "tickers": sorted({h["ticker"] for h in rows if h.get("ticker")})}
                       for company, rows in wanted.items() if not found[company]), key=lambda u: u["name"])
    return {"stocks": len(wanted), "unpriced": unpriced, "funds": out, "companies": set(wanted),
            "charts": chart_files(eligible, lists, found, sorted(days))}


def main():
    parser = argparse.ArgumentParser(description="Find the holdings that beat their fund")
    parser.add_argument("--data", type=Path, default=ROOT / "site/data")
    parser.add_argument("--output", type=Path, help="default: <data>/beating.json")
    parser.add_argument("--funds", nargs="*", help="only these funds, for a quick check")
    args = parser.parse_args()
    if args.funds and not args.output:
        parser.error("--funds needs --output, so a partial run can't replace the site's file")
    screen = json.loads((args.data / "screen.json").read_text())
    funds = screen["funds"] + reference_funds(screen)
    if args.funds:
        funds = [f for f in funds if f["ticker"] in args.funds]
    rows_of = {}
    for f in (f for f in funds if f["status"] == "Eligible"):
        path = args.data / "holdings" / f"{f['ticker']}.json"
        rows_of[f["ticker"]] = f.get("partial_holdings") or (json.loads(path.read_text())["holdings"] if path.exists() else [])
    overrides = yaml.safe_load((ROOT / "config/stock_symbols.yaml").read_text())["symbols"] or []
    settings = yaml.safe_load((ROOT / "config/settings.yaml").read_text())
    source = create(settings["data_source"])
    output = args.output or args.data / "beating.json"
    names = {o["name"]: o["yahoo"] for o in overrides}
    prices = Prices(source, names, output.parent / "candles")
    result = build(funds, rows_of, source, names, prices)
    charts, done, chosen = result.pop("charts"), result.pop("companies"), len(top_funds(funds))
    priced = result["stocks"] - len(result["unpriced"])
    for u in result["unpriced"]:
        logging.warning("no price: %s (%s)", u["name"], ", ".join(u["tickers"]) or "no ticker")
    print(f"{priced} of {result['stocks']} stocks priced, {len(result['funds'])} of {chosen} funds")
    if not result["funds"] or priced < MIN_PRICED * result["stocks"] or len(result["funds"]) < MIN_PRICED * chosen:
        sys.exit("Not publishing: too few prices")
    write_json(output, {"generated_at": datetime.now(timezone.utc).isoformat(), **result}, compact=True)
    folder = output.parent / "stock-prices"
    for theme, data in charts.items():
        write_json(folder / f"{theme}.json", data, compact=True)
    for path in folder.glob("*.json"):  # themes that are gone
        if path.stem not in charts:
            path.unlink()
    price_rest(funds, rows_of, prices, done)  # last, so the files above are safe if this is cut short
    etfs = {f["ticker"]: f["name"] for f in screen["funds"]} | {r["ticker"]: r["label"] for r in screen.get("reference") or []}
    etfs["SPY"] = "S&P 500 (SPY)"  # the Charts tab's Momentum Score compares with it
    if screen.get("benchmark"):
        etfs[screen["benchmark"]] = screen["benchmark"]
    try:
        listed = parse(Session().get(URL))
        etfs = {**liquid_etfs(listed, source.dollar_volumes([f["ticker"] for f in listed]), settings.get("chart_etfs") or []), **etfs}
    except Exception as error:  # the site's own ETFs still get their charts
        logging.warning("liquid ETFs skipped: %s", error)
    price_etfs({t: n for t, n in etfs.items() if not args.funds or t in args.funds}, prices)
    write_json(prices.folder / "index.json", {"generated_at": datetime.now(timezone.utc).isoformat(), "stocks": prices.charts}, compact=True)
    kept = {c["symbol"] for c in prices.charts} | {"index"}
    for path in prices.folder.glob("*.json"):
        if path.stem not in kept:
            path.unlink()
    print(f"{len(prices.charts)} candle charts")


if __name__ == "__main__":
    main()
