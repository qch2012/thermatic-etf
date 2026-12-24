import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pipeline.info import build, details
from pipeline.sources.yahoo import Yahoo, first_sentence

TODAY = "2026-12-24"


def yahoo(*responses):
    source = Yahoo()
    source.crumb = "test"
    return source, patch("pipeline.sources.yahoo.Session.get", side_effect=[json.dumps(r) for r in responses])


class InfoTest(unittest.TestCase):
    def test_yahoo_details_are_read_and_cleaned(self):
        source, answer = yahoo({"quoteSummary": {"error": None, "result": [{
            "price": {"longName": "A &amp; B Inc."}, "assetProfile": {"sector": "Technology", "longBusinessSummary": "A &amp; B Co. Ltd. makes <b>things</b>.\nIt was founded in 1990."},
            "calendarEvents": {"earnings": {"earningsDate": [{"raw": 1802206800}], "isEarningsDateEstimate": True, "earningsAverage": {"raw": 1.28751}}},
            "earningsHistory": {"history": [{"quarter": {"raw": 1790726400}, "epsActual": {"raw": 1.2}, "epsEstimate": {"raw": 1.08117}, "currency": "USD"},
                                            {"quarter": {"raw": 1798675200}, "epsActual": {}, "epsEstimate": {"raw": 1.3}}]},
            "earnings": {"financialCurrency": "USD", "financialsChart": {"yearly": [{"date": 2025, "revenue": {"raw": 900}, "earnings": {"raw": -35}}]}}}]}})
        with answer:
            info = source.company("AB")
        self.assertEqual((info["name"], info["sector"], info["category"], info["description"]), ("A & B Inc.", "Technology", None, "A & B Co. Ltd. makes things."))
        self.assertEqual((info["earnings_date"], info["earnings_estimated"], info["eps_estimate"], info["eps_currency"]), ("2027-02-09", True, 1.29, "USD"))
        self.assertEqual(info["quarters"], [{"end": "2026-09-30", "eps": 1.2, "estimate": 1.08}])  # one without a result is not reported yet
        self.assertEqual((info["currency"], info["years"]), ("USD", [{"year": 2025, "revenue": 900, "profit": -35}]))

    def test_a_long_description_is_cut_at_a_word(self):
        text = first_sentence("word " * 100)
        self.assertTrue(len(text) <= 221 and text.endswith("word…"))
        self.assertIsNone(first_sentence(None))

    def test_an_etf_has_no_earnings(self):
        source, answer = yahoo({"quoteSummary": {"result": [{"fundProfile": {"categoryName": "Large Growth"}}]}})
        with answer:
            info = source.company("QQQ")
        self.assertEqual((info["category"], info["earnings_date"], info["quarters"], info["years"]), ("Large Growth", None, [], []))

    def test_a_past_report_is_not_the_next_and_failures_stay_with_their_symbol(self):
        class Source:
            def company(self, symbol):
                if symbol == "BAD":
                    raise ValueError("gone")
                return {"earnings_date": "2026-11-03", "earnings_estimated": True, "eps_estimate": 1.0}

        info = details(Source(), "AB", TODAY)
        self.assertEqual((info["earnings_date"], info["eps_estimate"]), (None, None))
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(build(Source(), ["BAD", "AB"], Path(tmp), TODAY), 1)
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["AB.json"])


if __name__ == "__main__":
    unittest.main()
