"""Fear & Greed gauge (SPEC 6.10): our own market-mood score from Yahoo daily prices. Display only, never scored.

Six signals, each placed against its own last two years: how many standard deviations (σ) from its two-year average,
on a straight line from 0 (3σ fearful or more) through 50 (average) to 100 (3σ greedy or more). The score is their average.
Why not a rank: a rank puts any scare at the bottom of its year near 0, so a mild scare after a calm year read as low as a
crash. On a σ scale a crash still goes further than a scare, and the score moves about half as much week to week.
Four use market funds (SPY, VIX, TLT, HYG, LQD); two, Breadth and Strength, use our screened ETFs. It follows the idea
of CNN's index with the parts we can build; it is not CNN's number.
"""
from collections import deque
from statistics import fmean, pstdev

TICKERS = ("SPY", "^VIX", "TLT", "HYG", "LQD")
YEAR = 252  # trading days in the 52-week window for highs and lows
WINDOW = 504  # two years: the history each signal is compared with
SPREAD = 3  # σ from the average that reads as 0 or 100
MIN_FUNDS = 20  # a breadth or strength day needs this many funds with enough history
BANDS = [(25, "Extreme fear"), (45, "Fear"), (56, "Neutral"), (76, "Greed"), (101, "Extreme greed")]


def _market(closes):
    """{signal: {date: value}} from the market funds, higher = greedier. `closes`: {ticker: {date: adjusted close}}."""
    dates = sorted(set.intersection(*(set(closes[t]) for t in TICKERS)))
    spy, vix, tlt, hyg, lqd = ([closes[t][d] for d in dates] for t in TICKERS)
    def ret(series, i, n=20):
        return series[i] / series[i - n] - 1
    out = {"Momentum": {}, "Volatility": {}, "Safe haven": {}, "Junk bonds": {}}
    for i in range(124, len(dates)):
        d = dates[i]
        out["Momentum"][d] = spy[i] / fmean(spy[i - 124:i + 1]) - 1          # S&P 500 vs its 125-day average
        out["Volatility"][d] = -(vix[i] / fmean(vix[i - 49:i + 1]) - 1)     # VIX below its 50-day average = calm
        if i >= 20:
            out["Safe haven"][d] = ret(spy, i) - ret(tlt, i)                  # stocks beat Treasuries over 20 days
            out["Junk bonds"][d] = ret(hyg, i) - ret(lqd, i)                  # junk beat investment grade over 20 days
    return out


def _funds(funds):
    """Breadth: share of funds above their 50-day average. Strength: funds at a 52-week high minus those at a low, as a
    share of funds. A fund counts from the day it has 50 (breadth) or YEAR (strength) closes; a day needs MIN_FUNDS."""
    above, counted, highs, lows, full = {}, {}, {}, {}, {}
    for series in funds.values():
        dates = sorted(series)
        closes = [series[d] for d in dates]
        top, bottom, total = deque(), deque(), 0.0  # indexes of the window's max and min, best first
        for i, (d, c) in enumerate(zip(dates, closes)):
            total += c - (closes[i - 50] if i >= 50 else 0)
            if i >= 49:
                counted[d] = counted.get(d, 0) + 1
                above[d] = above.get(d, 0) + (c > total / 50)
            for window, better in ((top, lambda a, b: a >= b), (bottom, lambda a, b: a <= b)):
                while window and better(c, closes[window[-1]]):
                    window.pop()
                window.append(i)
                if window[0] <= i - YEAR:
                    window.popleft()
            if i >= YEAR - 1:
                full[d] = full.get(d, 0) + 1
                highs[d] = highs.get(d, 0) + (top[0] == i)
                lows[d] = lows.get(d, 0) + (bottom[0] == i)
    return {"Breadth": {d: above[d] / n for d, n in counted.items() if n >= MIN_FUNDS},
            "Strength": {d: (highs[d] - lows[d]) / n for d, n in full.items() if n >= MIN_FUNDS}}


def _place(values, i):
    """Day i against the WINDOW values up to and including it: 50 + 50 × (σ from their average) / SPREAD, kept to 0–100."""
    window = values[i - WINDOW + 1:i + 1]
    sigmas = (values[i] - fmean(window)) / (pstdev(window) or 1)
    return 50 + 50 * max(-1, min(1, sigmas / SPREAD))


def _label(score):
    return next(name for top, name in BANDS if score < top)


def gauge(closes, funds):
    """{as_of, score, label, week_ago, parts: {signal: 0–100}} on the last date every signal has; None with under WINDOW days.
    `closes`: {ticker: {date: close}} for TICKERS; `funds`: the same for the screened ETFs. Breadth or Strength is left
    out when too few funds have the history for it, rather than losing the whole gauge."""
    signals = _market(closes)
    signals.update({name: s for name, s in _funds(funds).items() if len(s) >= WINDOW + 5})
    dates = sorted(set.intersection(*(set(s) for s in signals.values())))
    if len(dates) < WINDOW + 5:
        return None
    series = {name: [s[d] for d in dates] for name, s in signals.items()}
    def score(i):
        return round(fmean(_place(v, i) for v in series.values()))
    last = len(dates) - 1
    now = score(last)
    return {"as_of": dates[last], "score": now, "label": _label(now), "week_ago": score(last - 5),
            "parts": {name: round(_place(v, last)) for name, v in series.items()}}
