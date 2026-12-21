"""Fear & Greed gauge (SPEC 6.10): our own market-mood score from Yahoo daily prices. Display only, never scored.

Four signals, each ranked against its own last year (0 = most fearful day of the year, 100 = most greedy), then averaged.
It follows the idea of CNN's index with the parts Yahoo has; it is not CNN's number.
"""
from statistics import fmean

TICKERS = ("SPY", "^VIX", "TLT", "HYG", "LQD")
YEAR = 252  # trading days a signal is ranked against
BANDS = [(25, "Extreme fear"), (45, "Fear"), (56, "Neutral"), (76, "Greed"), (101, "Extreme greed")]


def _signals(closes):
    """Aligned daily values per signal, higher = greedier. `closes`: {ticker: {date: adjusted close}}."""
    dates = sorted(set.intersection(*(set(c) for c in closes.values())))
    spy, vix, tlt, hyg, lqd = ([closes[t][d] for d in dates] for t in TICKERS)
    def ret(series, i, n=20):
        return series[i] / series[i - n] - 1
    out = {"dates": [], "Momentum": [], "Volatility": [], "Safe haven": [], "Junk bonds": []}
    for i in range(125, len(dates)):
        out["dates"].append(dates[i])
        out["Momentum"].append(spy[i] / fmean(spy[i - 124:i + 1]) - 1)        # S&P 500 vs its 125-day average
        out["Volatility"].append(-(vix[i] / fmean(vix[i - 49:i + 1]) - 1))   # VIX below its 50-day average = calm
        out["Safe haven"].append(ret(spy, i) - ret(tlt, i))                  # stocks beat Treasuries over 20 days
        out["Junk bonds"].append(ret(hyg, i) - ret(lqd, i))                  # junk beat investment grade over 20 days
    return out


def _rank(values, i):
    """Share of the last YEAR values, up to and including day i, at or below day i's value, as 0–100."""
    window = values[max(0, i - YEAR + 1):i + 1]
    return 100 * sum(v <= values[i] for v in window) / len(window)


def _label(score):
    return next(name for top, name in BANDS if score < top)


def gauge(closes):
    """{as_of, score, label, week_ago, parts: {signal: 0–100}} for the latest common date; None with under a year of data."""
    signals = _signals(closes)
    if len(signals["dates"]) < YEAR:
        return None
    names = [k for k in signals if k != "dates"]
    def score(i):
        return round(fmean(_rank(signals[n], i) for n in names))
    last = len(signals["dates"]) - 1
    now = score(last)
    return {"as_of": signals["dates"][last], "score": now, "label": _label(now), "week_ago": score(last - 5),
            "parts": {n: round(_rank(signals[n], last)) for n in names}}
