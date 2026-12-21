import unittest
from datetime import date, timedelta

from pipeline.gauge import gauge, _funds, _label

DAYS = [(date(2024, 1, 1) + timedelta(days=i)).isoformat() for i in range(600)]


def market(spy, vix, tlt, hyg, lqd):
    """Each argument: a function of the day index giving that ticker's close."""
    return {t: {d: f(i) for i, d in enumerate(DAYS)} for t, f in
            zip(("SPY", "^VIX", "TLT", "HYG", "LQD"), (spy, vix, tlt, hyg, lqd))}


def etfs(f, n=25):
    """n screened funds that follow f, each scaled and wiggled a little differently."""
    return {f"F{k}": {d: f(i) * (1 + k / 100) + (i * k % 3) * 0.05 for i, d in enumerate(DAYS)} for k in range(n)}


class GaugeTest(unittest.TestCase):
    def test_a_steady_rally_reads_greed_and_a_late_crash_reads_extreme_fear(self):
        flat = lambda i: 100
        # Calm for a year and a half, then stocks and junk bonds drop while VIX and Treasuries jump.
        crash = lambda up, down: (lambda i: up(i) if i < 596 else down(i))
        spy = crash(lambda i: 100 + i * 0.1, lambda i: 100 + 58 - (i - 595) * 3)
        result = gauge(market(spy=spy,
                              vix=crash(lambda i: 15 + (i % 7) * 0.1, lambda i: 15 + (i - 595) * 2),
                              tlt=crash(flat, lambda i: 100 + (i - 595)),
                              hyg=crash(lambda i: 100 + i * 0.02, lambda i: 112 - (i - 595)),
                              lqd=flat), etfs(spy))
        self.assertEqual(result["as_of"], DAYS[-1])
        self.assertLess(result["score"], 25)
        self.assertEqual(result["label"], "Extreme fear")
        self.assertGreater(result["week_ago"], result["score"])
        self.assertEqual(set(result["parts"]), {"Momentum", "Volatility", "Safe haven", "Junk bonds", "Breadth", "Strength"})

        # The mirror image: a sudden surge reads greed. A steady trend reads middling, since each signal is ranked
        # against its own year and a steady trend is that year's normal.
        spy = crash(lambda i: 100 + (i % 7), lambda i: 106 + (i - 595) * 3)
        surge = gauge(market(spy=spy,
                             vix=crash(lambda i: 20 + (i % 5) * 0.2, lambda i: 20 - (i - 595) * 1.5),
                             tlt=crash(flat, lambda i: 100 - (i - 595)),
                             hyg=crash(flat, lambda i: 100 + (i - 595)),
                             lqd=flat), etfs(spy))
        self.assertGreaterEqual(surge["score"], 76)
        self.assertEqual(surge["label"], "Extreme greed")

    def test_under_a_year_of_signals_gives_none(self):
        short = {t: dict(list(c.items())[:300]) for t, c in market(*(lambda i: 100,) * 5).items()}
        self.assertIsNone(gauge(short, etfs(lambda i: 100)))

    def test_breadth_and_strength(self):
        up = lambda i: 100 + i                                  # every day above its 50-day average, at a 52-week high
        down = lambda i: 1000 - i                               # below its average, at a 52-week low
        mixed = {**etfs(up, 15), **{f"D{k}": v for k, v in etfs(down, 5).items()}}
        result = _funds(mixed)
        self.assertEqual(result["Breadth"][DAYS[-1]], 15 / 20)
        self.assertEqual(result["Strength"][DAYS[-1]], (15 - 5) / 20)
        self.assertNotIn(DAYS[48], result["Breadth"])           # under 50 closes yet
        self.assertNotIn(DAYS[250], result["Strength"])         # under a year of closes yet
        self.assertEqual(_funds(etfs(up, 19)), {"Breadth": {}, "Strength": {}})  # under 20 funds: no reading
        # ...and then the gauge runs on the four market signals instead of giving up.
        calm = gauge(market(*(lambda i: 100 + i % 9,) * 5), etfs(up, 19))
        self.assertEqual(set(calm["parts"]), {"Momentum", "Volatility", "Safe haven", "Junk bonds"})

    def test_bands(self):
        self.assertEqual([_label(s) for s in (0, 24, 25, 44, 45, 55, 56, 75, 76, 100)],
                         ["Extreme fear", "Extreme fear", "Fear", "Fear", "Neutral", "Neutral", "Greed", "Greed", "Extreme greed", "Extreme greed"])


if __name__ == "__main__":
    unittest.main()
