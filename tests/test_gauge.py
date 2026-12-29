import math
import unittest
from datetime import date, timedelta

from pipeline.gauge import crisis_hedge, gauge, _funds, _label

DAYS = [(date(2024, 1, 1) + timedelta(days=i)).isoformat() for i in range(900)]


def market(spy, vix, tlt, hyg, lqd, vix3m=None):
    """Each argument: a function of the day index giving that ticker's close. VIX3M defaults to 10% above VIX (calm)."""
    vix3m = vix3m or (lambda i: vix(i) * 1.1)
    return {t: {d: f(i) for i, d in enumerate(DAYS)} for t, f in
            zip(("SPY", "^VIX", "TLT", "HYG", "LQD", "^VIX3M"), (spy, vix, tlt, hyg, lqd, vix3m))}


def etfs(f, n=25):
    """n screened funds that follow f, each scaled and wiggled a little differently."""
    return {f"F{k}": {d: f(i) * (1 + k / 100) + (i * k % 3) * 0.05 for i, d in enumerate(DAYS)} for k in range(n)}


class CrisisHedgeTest(unittest.TestCase):
    def closes(self, **slopes):
        return {t: {d: 1000 + i * slopes.get(t, -1) for i, d in enumerate(DAYS[:200])} for t in ("SPY", "IEF", "GLD", "DBMF")}

    def test_all_down_needs_stocks_treasuries_and_gold_but_not_dbmf(self):
        result = crisis_hedge(self.closes(DBMF=1))
        self.assertTrue(result["all_down"])
        self.assertEqual(result["as_of"], DAYS[199])
        self.assertAlmostEqual(result["returns"]["DBMF"], 1199 / 1108 - 1, places=6)  # 91 days earlier
        self.assertAlmostEqual(result["returns"]["SPY"], 801 / 892 - 1, places=6)
        self.assertFalse(crisis_hedge(self.closes(GLD=1))["all_down"])
        self.assertFalse(crisis_hedge(self.closes(IEF=0))["all_down"])  # flat is not down

    def test_uses_dates_all_four_share_and_none_when_too_short(self):
        closes = self.closes()
        del closes["GLD"][DAYS[199]]   # gold's last close is missing: everything ends a day earlier
        del closes["IEF"][DAYS[107]]   # and starts from the last shared close before the 3 months
        result = crisis_hedge(closes)
        self.assertEqual(result["as_of"], DAYS[198])
        self.assertAlmostEqual(result["returns"]["SPY"], 802 / 894 - 1, places=6)
        self.assertIsNone(crisis_hedge({t: dict(list(c.items())[:91]) for t, c in self.closes().items()}))
        self.assertIsNone(crisis_hedge({**self.closes(), "DBMF": {}}))


class GaugeTest(unittest.TestCase):
    def test_a_steady_rally_reads_greed_and_a_late_crash_reads_extreme_fear(self):
        flat = lambda i: 100
        # Calm for a year and a half, then stocks and junk bonds drop while VIX and Treasuries jump.
        crash = lambda up, down: (lambda i: up(i) if i < 896 else down(i))
        spy = crash(lambda i: 100 + i * 0.1, lambda i: 100 + 58 - (i - 895) * 3)
        result = gauge(market(spy=spy,
                              vix=crash(lambda i: 15 + (i % 7) * 0.1, lambda i: 15 + (i - 895) * 2),
                              tlt=crash(flat, lambda i: 100 + (i - 895)),
                              hyg=crash(lambda i: 100 + i * 0.02, lambda i: 112 - (i - 895)),
                              lqd=flat), etfs(spy))
        self.assertEqual(result["as_of"], DAYS[-1])
        self.assertLess(result["score"], 25)
        self.assertEqual(result["label"], "Extreme fear")
        self.assertGreater(result["week_ago"], result["score"])
        self.assertEqual(set(result["parts"]), {"Momentum", "Volatility", "Safe haven", "Junk bonds", "Breadth", "Strength"})

        # The mirror image: a sudden surge reads greed. A steady trend reads middling, since each signal is ranked
        # against its own year and a steady trend is that year's normal.
        spy = crash(lambda i: 100 + (i % 7), lambda i: 106 + (i - 895) * 3)
        surge = gauge(market(spy=spy,
                             vix=crash(lambda i: 20 + (i % 5) * 0.2, lambda i: 20 - (i - 895) * 1.5),
                             tlt=crash(flat, lambda i: 100 - (i - 895)),
                             hyg=crash(flat, lambda i: 100 + (i - 895)),
                             lqd=flat), etfs(spy))
        self.assertGreaterEqual(surge["score"], 76)
        self.assertEqual(surge["label"], "Extreme greed")

    def test_a_crash_reads_lower_than_a_mild_scare(self):
        # Two years of ordinary ups and downs, then a 9-day drop: mild, or six times deeper. A rank put both near 0.
        def shock(size):
            wave = lambda i, a: a * math.sin(i / 12)
            spy = lambda i: 100 + wave(i, 4) if i < 891 else 100 + wave(890, 4) - (i - 890) * size
            vix = lambda i: 18 - wave(i, 3) if i < 891 else 18 - wave(890, 3) + (i - 890) * size
            hyg = lambda i: 100 + wave(i, 1) if i < 891 else 100 + wave(890, 1) - (i - 890) * size / 4
            return gauge(market(spy=spy, vix=vix, tlt=lambda i: 100, hyg=hyg, lqd=lambda i: 100), etfs(spy))
        mild, crash = shock(0.5), shock(3)
        self.assertGreater(mild["score"], crash["score"] + 10)
        self.assertLess(crash["score"], 25)
        # Uncapped σ keeps going where the capped score stops: a crash past the 3σ cap reads deeper than -3.
        self.assertLess(crash["sigma"], -3)
        self.assertLess(crash["sigma"], mild["sigma"])

    def test_backwardation_is_vix_above_vix3m_on_the_last_day(self):
        calm = market(*(lambda i: 100 + i % 9,) * 5)
        self.assertFalse(gauge(calm, {})["backwardation"])
        panic = market(*(lambda i: 100 + i % 9,) * 5, vix3m=lambda i: 90)
        self.assertTrue(gauge(panic, {})["backwardation"])
        del calm["^VIX3M"][DAYS[-1]]  # no VIX3M close that day: unknown, not calm
        self.assertIsNone(gauge(calm, {})["backwardation"])

    def test_under_two_years_of_signals_gives_none(self):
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
