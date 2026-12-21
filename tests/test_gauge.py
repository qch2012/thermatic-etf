import unittest
from datetime import date, timedelta

from pipeline.gauge import gauge, _label

DAYS = [(date(2024, 1, 1) + timedelta(days=i)).isoformat() for i in range(600)]


def market(spy, vix, tlt, hyg, lqd):
    """Each argument: a function of the day index giving that ticker's close."""
    return {t: {d: f(i) for i, d in enumerate(DAYS)} for t, f in
            zip(("SPY", "^VIX", "TLT", "HYG", "LQD"), (spy, vix, tlt, hyg, lqd))}


class GaugeTest(unittest.TestCase):
    def test_a_steady_rally_reads_greed_and_a_late_crash_reads_extreme_fear(self):
        flat = lambda i: 100
        # Calm for a year and a half, then stocks and junk bonds drop while VIX and Treasuries jump.
        crash = lambda up, down: (lambda i: up(i) if i < 596 else down(i))
        result = gauge(market(spy=crash(lambda i: 100 + i * 0.1, lambda i: 100 + 58 - (i - 595) * 3),
                              vix=crash(lambda i: 15 + (i % 7) * 0.1, lambda i: 15 + (i - 595) * 2),
                              tlt=crash(flat, lambda i: 100 + (i - 595)),
                              hyg=crash(lambda i: 100 + i * 0.02, lambda i: 112 - (i - 595)),
                              lqd=flat))
        self.assertEqual(result["as_of"], DAYS[-1])
        self.assertLess(result["score"], 25)
        self.assertEqual(result["label"], "Extreme fear")
        self.assertGreater(result["week_ago"], result["score"])
        self.assertEqual(set(result["parts"]), {"Momentum", "Volatility", "Safe haven", "Junk bonds"})

        # The mirror image: a sudden surge reads greed. A steady trend reads middling, since each signal is ranked
        # against its own year and a steady trend is that year's normal.
        surge = gauge(market(spy=crash(lambda i: 100 + (i % 7), lambda i: 106 + (i - 595) * 3),
                             vix=crash(lambda i: 20 + (i % 5) * 0.2, lambda i: 20 - (i - 595) * 1.5),
                             tlt=crash(flat, lambda i: 100 - (i - 595)),
                             hyg=crash(flat, lambda i: 100 + (i - 595)),
                             lqd=flat))
        self.assertGreaterEqual(surge["score"], 76)
        self.assertEqual(surge["label"], "Extreme greed")

    def test_under_a_year_of_signals_gives_none(self):
        short = {t: dict(list(c.items())[:300]) for t, c in market(*(lambda i: 100,) * 5).items()}
        self.assertIsNone(gauge(short))

    def test_bands(self):
        self.assertEqual([_label(s) for s in (0, 24, 25, 44, 45, 55, 56, 75, 76, 100)],
                         ["Extreme fear", "Extreme fear", "Fear", "Fear", "Neutral", "Neutral", "Greed", "Greed", "Extreme greed", "Extreme greed"])


if __name__ == "__main__":
    unittest.main()
