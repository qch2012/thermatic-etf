import argparse
from bisect import bisect_right
from datetime import date, datetime, timedelta, timezone
import json
import logging
import math
from pathlib import Path
from statistics import median, stdev
import sys
import tempfile

import yaml

from .checks import check
from .gauge import TICKERS as GAUGE_TICKERS, gauge
from .holdings import fill_holdings
from .method import WEIGHTS, classify, score
from .sources import create
from .sources.directory import URL, parse
from .sources.http import Session

ROOT = Path(__file__).resolve().parents[1]
GROUPS = ["Technology", "Physical world", "Social", "Broad thematic"]


def write_json(path, data, compact=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, allow_nan=False, separators=(",", ":")) if compact else json.dumps(data, allow_nan=False, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as file:
        file.write(text)
        temporary = Path(file.name)
    temporary.replace(path)


# Trend heatmap (SPEC 6.8): display only, never scored.
TREND_DAYS = {"1m": 30, "3m": 91, "6m": 182, "1y": 365}
# Annualized realized-vol windows (trading days) matched to trend periods: 63d floor for 1M/3M, 126d for 6M, 252d for 1Y.
TREND_RV_WINDOWS = {"rv63": (63, 20), "rv126": (126, 100), "rv252": (252, 200)}


def trend(prices):
    """Return over each period: last close / last close on or before (last date - days) - 1. None if too young.
    Plus `ytd` (since the previous year's last close, on or before Dec 31), `1w` (last 7 days), `<period>_prev` for each
    period (what it was 7 days earlier, to show whether a move is getting better or worse; `ytd_prev` keeps the same Dec 31
    start, so it is None in the year's first week), and annualized realized volatility (`rv63`, `rv126`, `rv252`) over
    trailing daily log returns for volatility-adjusted ranking and the ±0.25σ Flat threshold."""
    last = date.fromisoformat(prices[-1]["date"])

    def change(days, ago=0):
        end, base = ([p["adjusted_close"] for p in prices if p["date"] <= (last - timedelta(days=d)).isoformat()][-1:] for d in (ago, ago + days))
        return end[0] / base[0] - 1 if base else None

    def realized_vol(window, minimum):
        closes = [p["adjusted_close"] for p in prices[-(window + 1):] if p["adjusted_close"] is not None and p["adjusted_close"] > 0]
        if len(closes) <= minimum:
            return None
        returns = [math.log(b / a) for a, b in zip(closes, closes[1:])]
        return stdev(returns) * math.sqrt(252)

    ytd = (last - date(last.year - 1, 12, 31)).days
    return {**{key: change(days) for key, days in TREND_DAYS.items()}, "ytd": change(ytd), "1w": change(7),
            **{f"{key}_prev": change(days, ago=7) for key, days in TREND_DAYS.items()}, "ytd_prev": change(ytd - 7, ago=7) if ytd > 7 else None,
            **{key: realized_vol(window, minimum) for key, (window, minimum) in TREND_RV_WINDOWS.items()}}


def versus(members, price_files, benchmark):
    """SPEC 6.8, display only: each theme's daily gap to the benchmark per trend period, both measured from the period's start.
    `members`: theme -> tickers. Theme return on a day = median of its funds, leaving out those younger than the period (as in `trend`).
    Returns {"dates": {period: [...]}, "gaps": {theme: {period: [...]}}}, one gap per benchmark trading day after the start."""
    def returns(ticker, start, days):  # None if it has no close on or before start; a missing day uses the last close before it
        dates, closes = price_files[ticker]["dates"], price_files[ticker]["adjusted_close"]
        base = bisect_right(dates, start) - 1
        return [closes[bisect_right(dates, day) - 1] / closes[base] - 1 for day in days] if base >= 0 else None

    out = {"dates": {}, "gaps": {theme: {} for theme in members}}
    if benchmark not in price_files:
        return out
    trading = price_files[benchmark]["dates"]
    last = date.fromisoformat(trading[-1])
    starts = {**{key: last - timedelta(days=days) for key, days in TREND_DAYS.items()}, "ytd": date(last.year - 1, 12, 31)}
    for key, start in starts.items():
        start = start.isoformat()
        days = [day for day in trading if day > start]
        base = returns(benchmark, start, days)
        if base is None:
            continue
        out["dates"][key] = days
        for theme, tickers in members.items():
            lines = [line for line in (returns(t, start, days) for t in tickers if t in price_files) if line]
            if lines:
                out["gaps"][theme][key] = [round(median(values) - b, 4) for values, b in zip(zip(*lines), base)]
    return out


def three_years_before(day):
    try:
        return day.replace(year=day.year - 3)
    except ValueError:  # Feb 29
        return day.replace(year=day.year - 3, day=28)


def write_history(directory, result):
    """SPEC 6.4 / contract "History snapshots": one compact file per UTC run date, plus index.json of the dates."""
    day = result["generated_at"][:10]
    funds = {f["ticker"]: [f["theme"], f["rank"], None if f["score"] is None else round(f["score"], 2),
                           None if f["net_assets"] is None else round(f["net_assets"])] for f in result["funds"]}
    write_json(directory / f"{day}.json", {"date": day, "funds": funds}, compact=True)
    write_json(directory / "index.json", sorted(p.stem for p in directory.glob("????-??-??.json")), compact=True)


class CheckFailed(RuntimeError):
    pass


def run(settings, output, cache_dir, directory_text=None):
    taxonomy = yaml.safe_load((ROOT / "config/themes.yaml").read_text())
    themes = {rule["theme"]: rule["group"] for rule in taxonomy["themes"]}
    source_name = settings["data_source"]
    source = create(source_name)
    directory = parse(directory_text if directory_text is not None else Session().get(URL))
    candidates = []
    for f in directory:
        theme = classify(f["ticker"], f["name"], taxonomy)
        if theme:
            candidates.append({**f, "theme": theme, "group": themes[theme]})
    if not candidates:
        raise ValueError("No classified funds; not publishing")
    links = json.loads((ROOT / "config/issuer_links.json").read_text())
    overrides = yaml.safe_load((ROOT / "config/aum_overrides.yaml").read_text())["funds"]
    funds, failures = [], []
    for candidate in candidates:
        ticker = candidate["ticker"]
        # Provider-specific caches prevent synthetic data from becoming a Yahoo fallback.
        cache = cache_dir / source_name / f"{ticker}.json"
        try:
            data = {**source.history(ticker), **source.profile(ticker)}
            data["fetched_at"] = datetime.now(timezone.utc).isoformat()
            write_json(cache, data)
            stale = False
        except Exception as error:
            logging.warning("%s: %s", ticker, error)
            failures.append({"ticker": ticker, "error": str(error)})
            if cache.exists():
                data = json.loads(cache.read_text())
                stale = True
            else:  # no last-good data: still published, as "No price data" (gate), listed in failed_fetches
                data = {"first_trade_date": None, "prices": [], "net_assets": None, "expense_ratio": None,
                        "assets_source": "Fetch failed", "fetched_at": None}
                stale = False
        for warning in data.get("warnings", []):
            logging.warning("%s: %s", ticker, warning)
        fund = {**candidate, **data, "stale": stale, "issuer_url": links.get(ticker)}
        fund["assets_as_of"] = (data["fetched_at"] or date.today().isoformat())[:10]
        fund["assets_stale"] = stale or data["fetched_at"] is None
        if fund["net_assets"] is None and ticker in overrides:
            override = overrides[ticker]
            fund.update(net_assets=override["net_assets_musd"] * 1e6, assets_source=override["source"], assets_as_of=override["as_of"])
            fund["assets_stale"] = (date.today() - date.fromisoformat(override["as_of"])).days > 45
        funds.append(fund)
    summaries, no_eligible = [], []
    for theme, group in themes.items():
        members = [f for f in funds if f["theme"] == theme]
        window = score(members)
        eligible = [f["net_assets"] for f in members if f["status"] == "Eligible"]
        if eligible:
            summaries.append({"theme": theme, "group": group, "window": window, "candidates": len(members),
                              "eligible": len(eligible), "largest_net_assets": max(eligible)})
        else:
            no_eligible.append({"theme": theme, "group": group, "candidates": [
                {key: f[key] for key in ("ticker", "name", "status")} for f in sorted(members, key=lambda f: f["ticker"])]})
    # SPEC 5.6: themes by largest eligible fund; themes without one listed separately. Group order is our choice.
    summaries.sort(key=lambda t: (GROUPS.index(t["group"]), -t["largest_net_assets"], t["theme"]))
    no_eligible.sort(key=lambda t: (GROUPS.index(t["group"]), t["theme"]))
    order = {t["theme"]: i for i, t in enumerate(summaries + no_eligible)}
    # Price files for the charts: last 3 calendar years of adjusted closes, every fund with price data.
    last_dates = [f["prices"][-1]["date"] for f in funds if f["prices"]]
    price_files = {}
    window_starts = {t["theme"]: t["window"]["start"] for t in summaries if t["window"]}
    fund_closes = {}  # full history for the Fear & Greed gauge, which compares against two years after a 52-week lookback
    for fund in funds:
        prices = [p for p in fund.pop("prices") if p["adjusted_close"] is not None]
        if prices:
            fund_closes[fund["ticker"]] = {p["date"]: p["adjusted_close"] for p in prices}
            fund["trend"] = trend(prices)
            # A stale peer pulls the theme's common end back; keep every file back to the theme window start.
            start = min(three_years_before(date.fromisoformat(prices[-1]["date"])).isoformat(),
                        window_starts.get(fund["theme"], "9999"))
            prices = [p for p in prices if p["date"] >= start]
            price_files[fund["ticker"]] = {"ticker": fund["ticker"], "dates": [p["date"] for p in prices],
                                           "adjusted_close": [p["adjusted_close"] for p in prices]}
    def display_prices(ticker):
        """SPEC 6.8 display-only fund: writes its last 3 years' price file and returns its trend."""
        prices = [p for p in source.history(ticker)["prices"] if p["adjusted_close"] is not None]
        start = three_years_before(date.fromisoformat(prices[-1]["date"])).isoformat()
        kept = [p for p in prices if p["date"] >= start]
        price_files[ticker] = {"ticker": ticker, "dates": [p["date"] for p in kept],
                               "adjusted_close": [p["adjusted_close"] for p in kept]}
        return trend(prices)

    reference = []  # SPEC 6.8: display only; a failed reference fund never blocks publishing
    for ticker, label in settings.get("reference", {}).items():
        try:
            reference.append({"ticker": ticker, "label": label, "trend": display_prices(ticker)})
        except Exception as error:
            logging.warning("reference %s: %s", ticker, error)
    benchmark = settings.get("benchmark")  # SPEC 6.8: for the momentum charts; never blocks publishing
    benchmark_trend = None
    if benchmark:
        try:
            benchmark_trend = display_prices(benchmark)
        except Exception as error:
            logging.warning("benchmark %s: %s", benchmark, error)
            benchmark = None
    fear_greed = None  # SPEC 6.10: our own Fear & Greed gauge; display only, never blocks publishing
    try:
        fear_greed = gauge({t: {p["date"]: p["adjusted_close"] for p in source.history(t)["prices"] if p["adjusted_close"]}
                            for t in GAUGE_TICKERS},
                           fund_closes)  # every screened fund with prices
    except Exception as error:
        logging.warning("fear & greed gauge: %s", error)
    top10 = {f["ticker"]: f.pop("top10", None) for f in funds}  # published only for funds without full holdings
    holdings_files = []  # written only after checks pass, like price files
    if source_name != "stub":  # synthetic screens get no real holdings; keeps stub runs offline
        try:
            fill_holdings(funds, output.parent / "holdings", lambda path, data: holdings_files.append((path, data)), top10)
        except Exception as error:  # SPEC 4.1: holdings failures never block publishing
            logging.warning("holdings skipped: %s", error)
            holdings_files.clear()
            for fund in funds:
                fund.pop("top_holdings", None)
                fund.pop("partial_holdings", None)
    reference_files = []  # apart from the funds' files, so they never reach matching or overlap
    if source_name != "stub":
        try:
            fill_holdings([{"ticker": r["ticker"], "status": "Eligible"} for r in reference], output.parent / "holdings",
                          lambda path, data: reference_files.append((path, data)))
        except Exception as error:
            logging.warning("reference holdings skipped: %s", error)
            reference_files.clear()
    result = {"data_source": source_name, "synthetic": source_name == "stub",
              "generated_at": datetime.now(timezone.utc).isoformat(), "data_as_of": max(last_dates, default=None),
              "weights": WEIGHTS, "themes": summaries,
              "no_eligible_themes": no_eligible,
              "funds": sorted(funds, key=lambda f: (order[f["theme"]], f["rank"] is None, f["rank"] or 0, f["ticker"])),
              "failed_fetches": failures, "missing_issuer_links": [f["ticker"] for f in funds if not f["issuer_url"]],
              "reference": reference, "benchmark": benchmark, "benchmark_trend": benchmark_trend, "fear_greed": fear_greed}
    previous = json.loads(output.read_text()) if output.exists() else None
    errors, notes = check(result, previous)
    for note in notes:
        logging.warning(note)
    if errors:
        raise CheckFailed("; ".join(errors))
    gaps = versus({t["theme"]: [f["ticker"] for f in funds if f["theme"] == t["theme"] and f["status"] == "Eligible"] for t in summaries},
                  price_files, benchmark)
    # Publish: price files, then drop files of tickers not in this run, then the main file.
    for ticker, prices in price_files.items():
        write_json(output.parent / "prices" / f"{ticker}.json", prices)
    for path, data in holdings_files + reference_files:
        write_json(path, data)
    tickers = {f["ticker"] for f in funds} | set(price_files)  # keeps benchmark and reference files too
    for old in (output.parent / "prices").glob("*.json"):
        if old.stem not in tickers:
            old.unlink()
    write_json(output.parent / "versus.json", gaps, compact=True)
    write_history(output.parent / "history", result)
    write_json(output, result)
    return result


def main():
    parser = argparse.ArgumentParser(description="Refresh the thematic ETF screen")
    parser.add_argument("--settings", type=Path, default=ROOT / "config/settings.yaml")
    parser.add_argument("--output", type=Path, default=ROOT / "site/data/screen.json")
    parser.add_argument("--directory", type=Path, help="Saved Nasdaq directory for offline testing")
    args = parser.parse_args()
    try:
        result = run(yaml.safe_load(args.settings.read_text()), args.output, ROOT / ".cache", args.directory.read_text() if args.directory else None)
    except CheckFailed as error:
        sys.exit(f"Not publishing: {error}")
    print(f"Wrote {args.output}: {len(result['funds'])} funds ({result['data_source']})")


if __name__ == "__main__":
    main()
