import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pipeline.info import build, details
from pipeline.sources.yahoo import Yahoo

TODAY = "2026-12-24"


def yahoo(*responses):
    source = Yahoo()
    source.crumb = "test"
    return source, patch("pipeline.sources.yahoo.Session.get", side_effect=[json.dumps(r) for r in responses])


class InfoTest(unittest.TestCase):
    def test_yahoo_details_are_read_and_cleaned(self):
        source, answer = yahoo({"quoteSummary": {"error": None, "result": [{
            "price": {"longName": "A &amp; B Inc."}, "assetProfile": {"sector": "Technology", "industry": "Software", "longBusinessSummary": "Makes <b>things</b>.\n" + "x" * 3000},
            "calendarEvents": {"earnings": {"earningsDate": [{"raw": 1802206800}], "isEarningsDateEstimate": True, "earningsAverage": {"raw": 1.28751}}}}]}})
        with answer:
            info = source.company("AB")
        self.assertEqual((info["name"], info["sector"], info["category"]), ("A & B Inc.", "Technology", None))
        self.assertTrue(info["description"].startswith("Makes things. x") and len(info["description"]) == 2001)
        self.assertEqual((info["earnings_date"], info["earnings_estimated"], info["eps_estimate"]), ("2027-02-09", True, 1.29))

    def test_an_etf_has_no_earnings(self):
        source, answer = yahoo({"quoteSummary": {"result": [{"fundProfile": {"categoryName": "Large Growth"}}]}})
        with answer:
            info = source.company("QQQ")
        self.assertEqual((info["category"], info["earnings_date"], info["eps_estimate"]), ("Large Growth", None, None))

    def test_only_safe_headlines_about_the_symbol(self):
        item = {"title": "One", "publisher": "P", "link": "https://x.test/1", "providerPublishTime": 1798134459, "relatedTickers": ["AB"]}
        source, answer = yahoo({"news": [item, {**item, "relatedTickers": ["CD"]}, {**item, "link": "javascript:alert(1)"}, *[item] * 6]})
        with answer:
            news = source.news("AB")
        self.assertEqual(len(news), 5)
        self.assertEqual(news[0], {"title": "One", "source": "P", "url": "https://x.test/1", "time": "2026-12-24T17:47+00:00"})

    def test_a_past_report_is_not_the_next_and_failures_stay_with_their_symbol(self):
        class Source:
            def company(self, symbol):
                if symbol == "BAD":
                    raise ValueError("gone")
                return {"earnings_date": "2026-11-03", "earnings_estimated": True, "eps_estimate": 1.0}

            def news(self, symbol):
                raise ValueError("no news")

        info = details(Source(), "AB", TODAY)
        self.assertEqual((info["earnings_date"], info["eps_estimate"], info["news"]), (None, None, []))
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(build(Source(), ["BAD", "AB"], Path(tmp), TODAY), 1)
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["AB.json"])


if __name__ == "__main__":
    unittest.main()
