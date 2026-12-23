import unittest

from pipeline.track import common, leading, period_return, update


def row(name, weight):
    return {"name": name, "ticker": name, "weight": weight, "company": f"c:{name}"}


def result(fund, *top):
    return {"periods": {"6m": {"fund": fund, "top": [{"name": n, "ticker": n, "return": r, "gaps": [r - fund] * 5} for n, r in top]}}}


def closes(**by_day):
    return [{"date": f"2027-{d[1:3]}-{d[3:]}", "adjusted_close": v} for d, v in by_day.items()]


def month(day):
    return {"date": day, "start": None, "end": None, "closed": False,
            "themes": {"T": {"leading": [{"ticker": "A", "return": None}], "common": [], "funds": [{"ticker": "F", "return": None}]}}}


class TrackTest(unittest.TestCase):
    def test_leading_takes_each_fund_in_turn_and_skips_repeats(self):
        rows = {"F1": [row("A", .3), row("B", .2)], "F2": [row("A", .3), row("C", .2)], "NEW": [row("B", .1)]}
        out, left = leading(["F1", "F2", "NEW"], {"F1": result(.1, ("A", .5), ("B", .4), ("GONE", .3)), "F2": result(.2, ("A", .5), ("C", .3))}, rows)
        self.assertEqual([(s["ticker"], s["from"], s["held"]) for s in out], [("A", "F1", 2), ("C", "F2", 1), ("B", "F1", 2)])
        self.assertEqual((out[1]["lead"], left), (0.1, ["NEW"]))

    def test_leading_ignores_companies_outside_the_30_largest(self):
        rows = {"F": [row(f"S{i}", .02) for i in range(30)] + [row("B", .01)]}
        self.assertEqual(leading(["F"], {"F": result(0, ("B", .9), ("S1", .1))}, rows)[0][0]["ticker"], "S1")

    def test_leading_is_worked_out_per_period(self):
        month = {"fund": .1, "top": [{"name": "B", "ticker": "B", "return": .4, "gaps": [.3, .1, None, .1, .1]}]}
        results = {"F": {"periods": {**result(0, ("A", .5))["periods"], "1m": month}}}
        rows = {"F": [row("A", .3), row("B", .2)]}
        picks = lambda *period: [(s["ticker"], s["lead"]) for s in leading(["F"], results, rows, *period)[0]]
        self.assertEqual((picks(), picks("1m"), leading(["F"], results, rows, "1y")), ([("A", .5)], [("B", .3)], ([], ["F"])))
        always = lambda gaps: leading(["F"], {"F": {"periods": {"6m": {"fund": 0, "top": [{"name": "A", "ticker": "A", "return": .5, "gaps": gaps}]}}}}, rows)[0][0]["always"]
        self.assertEqual([always([.1] * 5), always([.1, .1, .1, .1, None]), always([.1, 0, .1, .1, .1])], [True, False, False])

    def test_common_needs_two_holders_unless_there_is_one_fund(self):
        full = {"F1": [row("A", .1), row("B", .5)], "F2": [row("A", .3)]}
        self.assertEqual([(c[1], round(c[3], 6)) for c in common(full)], [("A", .2)])
        self.assertEqual([c[1] for c in common({"F1": full["F1"]})], ["B", "A"])

    def test_a_month_starts_after_its_picks_and_closes_where_the_next_starts(self):
        days = ["2027-01-04", "2027-01-05", "2027-02-01", "2027-02-02", "2027-02-03"]
        prices = closes(d0104=50, d0105=100, d0201=110, d0202=120, d0203=60)
        months = [month("2027-01-04")]
        update(months, days[:1], lambda s: prices, lambda s: prices)
        self.assertIsNone(months[0]["start"])
        update(months, days[:3], lambda s: prices, lambda s: prices)
        first = months[0]["themes"]["T"]["leading"][0]
        self.assertEqual((months[0]["start"], months[0]["end"], first["return"], months[0]["closed"]), ("2027-01-05", "2027-02-01", .1, False))
        months.append(month("2027-02-01"))
        update(months, days, lambda s: prices, lambda s: prices)
        self.assertEqual((first["return"], months[0]["end"], months[0]["closed"]), (.2, "2027-02-02", True))
        self.assertEqual(months[1]["themes"]["T"]["leading"][0]["return"], -.5)
        update(months, days, lambda s: closes(d0105=1, d0202=9), lambda s: prices)
        self.assertEqual(first["return"], .2)  # a closed month never changes

    def test_a_failed_price_keeps_the_last_return_and_a_delisted_stock_its_last_price(self):
        months = [month("2027-01-04")]
        months[0]["themes"]["T"]["leading"][0]["return"] = .07
        self.assertEqual(update(months, ["2027-01-05", "2027-01-06"], lambda s: None, lambda s: closes(d0105=10, d0106=11)), (1, 2))
        self.assertEqual(months[0]["themes"]["T"]["leading"][0]["return"], .07)
        self.assertEqual(period_return(closes(d0105=10, d0106=12), "2027-01-05", "2027-03-01"), .2)
        self.assertIsNone(period_return(closes(d0106=12), "2027-01-05", "2027-03-01"))


if __name__ == "__main__":
    unittest.main()
