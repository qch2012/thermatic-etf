import json
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

from pipeline.beating import CHART_POOL, POOL, Prices, build, liquid_etfs, pool, price_etfs, price_rest, reference_funds, same_company, steady, yahoo_symbols

DAYS = [(date(2025, 6, 1) + timedelta(days=i)).isoformat() for i in range(500)]


def series(growth, days=DAYS):
    """Flat at 100 until the last 10 days, then up by `growth`."""
    return [{"date": d, "adjusted_close": 100 * (1 + growth if i >= len(days) - 10 else 1)} for i, d in enumerate(days)]


class Source:
    def __init__(self, stocks):
        self.stocks, self.calls = stocks, []

    def history(self, ticker):
        return {"prices": series(0.10)}

    def stock(self, symbol):
        self.calls.append(symbol)
        names, currency, prices = self.stocks[symbol]
        candles = [[p["date"], *[p["adjusted_close"]] * 4, 1000] for p in prices]
        return {"names": names, "currency": currency, "prices": prices, "candles": candles}


def fund(ticker="F", rank=1):
    return {"ticker": ticker, "theme": "T", "status": "Eligible", "rank": rank}


def row(name, ticker, weight=0.1):
    return {"name": name, "ticker": ticker, "weight": weight, "company": name}


class BeatingTest(unittest.TestCase):
    def test_liquid_etfs_skip_thin_leveraged_and_inverse_funds(self):
        names = {"GLD": "SPDR Gold Shares", "THIN": "Thin ETF", "KMLM": "Mount Lucas ETF", "NEW": "No volume yet ETF",
                 "TQQQ": "ProShares UltraPro QQQ", "TBT": "ProShares UltraShort 20+ Year Treasury", "SH": "ProShares Short S&P500", "SPXS": "Direxion Daily S&P 500 Bear 3X ETF",
                 "AAPD": "Direxion Daily AAPL Bear 1X ETF", "SVXY": "ProShares Short VIX Short Term Futures ETF",
                 "PULS": "PGIM Ultra Short Bond ETF", "JPST": "JPMorgan Ultra-Short Income ETF", "DUSB": "Dimensional Ultrashort Fixed Income ETF",
                 "VGSH": "Vanguard Short-Term Treasury ETF", "SUB": "iShares Short-Term National Muni Bond ETF"}
        volumes = {t: 20e6 for t in names} | {"THIN": 19.9e6, "KMLM": 11e6}
        del volumes["NEW"]
        listed = [{"ticker": t, "name": n} for t, n in names.items()]
        self.assertEqual(set(liquid_etfs(listed, volumes, ["KMLM"])), {"GLD", "KMLM", "PULS", "JPST", "DUSB", "VGSH", "SUB"})

    def test_issuer_tickers_become_yahoo_symbols(self):
        for ticker, expected in {"AVGO": ["AVGO"], "GRMN UN": ["GRMN"], "MOG/A": ["MOG-A"], "MOG.A": ["MOG-A"], "700 HK": ["0700.HK"],
                                 "4704 JP": ["4704.T"], "285A": ["285A.T"], "BA/ LN": ["BA.L"], "603986 C1": ["603986.SS"], "-": [], "": []}.items():
            self.assertEqual(yahoo_symbols(ticker), expected, ticker)
        self.assertIn("HEXA-B.ST", yahoo_symbols("HEXAB SS"))
        self.assertEqual(yahoo_symbols("RNO", "France"), ["RNO", "RNO.PA"])
        self.assertEqual(yahoo_symbols("BA.", "United Kingdom"), ["BA", "BA.L"])

    def test_company_names(self):
        for a, b in [("TENCENT HOLDINGS LTD", "Tencent Holdings Limited"), ("INTL BUSINESS MACHINES", "International Business Machines Corporation"),
                     ("COOPER COS INC/THE", "The Cooper Companies, Inc."), ("ERICSSON LM-B SHS", "Telefonaktiebolaget LM Ericsson (publ)")]:
            self.assertTrue(same_company(a, b), a)
        for a, b in [("ACCTON TECHNOLOGY", "HODL 1,inc."), ("BAE SYSTEMS PLC", "The Boeing Company")]:
            self.assertFalse(same_company(a, b), a)

    def test_a_symbol_of_another_company_is_never_used(self):
        source = Source({"2345.TW": (["HODL 1,inc."], "USD", series(0.9))})
        result = build([fund()], {"F": [row("ACCTON TECHNOLOGY", "2345")]}, source, {})
        self.assertEqual([u["name"] for u in result["unpriced"]], ["ACCTON TECHNOLOGY"])
        self.assertEqual(result["funds"]["F"]["periods"]["1m"]["top"], [])

    def test_every_held_stock_gets_a_candle_file_from_one_call(self):
        jump = [{**p, "adjusted_close": p["adjusted_close"] * (10 if i < 300 else 1)} for i, p in enumerate(series(0.2))]  # data error at 300
        source = Source({"A": (["Alpha"], "USD", jump), "Z": (["Zulu"], "USD", series(0.1))})
        rows_of = {"F": [row("Alpha", "A"), row("Nobody", "N")], "G": [row("Alpha", "A"), row("Zulu", "Z"), row("Zero", "ZERO", 0)]}
        with tempfile.TemporaryDirectory() as folder:
            prices = Prices(source, {}, Path(folder))
            result = build([fund()], rows_of, source, {}, prices)
            price_rest([fund(), fund("G")], rows_of, prices, result["companies"])
            self.assertEqual([(c["company"], c["symbol"]) for c in prices.charts], [("Alpha", "A"), ("Zulu", "Z")])
            price_etfs({"GONE": "No price", "A": "Alpha ETF"}, prices)
            self.assertEqual(prices.charts[2:], [{"company": None, "symbol": "A", "name": "Alpha ETF", "currency": "USD", "date": DAYS[-1], "last": prices.charts[0]["last"],
                                                   "change": prices.charts[0]["change"], "etf": True}])
            alpha = json.loads((Path(folder) / "A.json").read_text())
        self.assertEqual(source.calls[:3], ["A", "N", "Z"])  # each once; unpriced ones are not tried again
        self.assertEqual((alpha["currency"], alpha["candles"][0]), ("USD", [DAYS[300], 100, 100, 100, 100, 1000]))

    def test_ranked_by_gap_above_the_fund_only(self):
        source = Source({t: ([n], "USD", series(g)) for t, n, g in [("A", "Alpha", 0.2), ("B", "Bravo", 0.5), ("C", "Charlie", 0.05), ("D", "Delta", 0.10)]})
        rows = [row("Alpha", "A"), row("Bravo", "B"), row("Charlie", "C"), row("Delta", "D")]
        month = build([fund()], {"F": rows}, source, {})["funds"]["F"]["periods"]["1m"]
        self.assertEqual([s["ticker"] for s in month["top"]], ["B", "A"])  # Delta only equals the fund
        self.assertEqual((month["priced"], month["ahead"]), (4, 2))
        self.assertEqual(month["top"][0]["gaps"], [0.4] * 5)

    def test_returns_are_in_usd(self):
        # The stock gains 50% in yen while the yen halves (100 to 200 per USD): 25% down in USD.
        source = Source({"7000.T": (["Yen Maker"], "JPY", series(0.5)), "JPY=X": (["USD/JPY"], "JPY", series(1.0))})
        month = build([fund()], {"F": [row("Yen Maker", "7000 JP")]}, source, {})["funds"]["F"]["periods"]["1m"]
        self.assertEqual((month["priced"], month["ahead"]), (1, 0))

    def test_chart_closes_follow_the_funds_days(self):
        # Bravo trades every other day and started late, Charlie is suspended, and G is outside the top 5 funds.
        source = Source({"A": (["Alpha"], "USD", series(0.2)), "B": (["Bravo"], "USD", series(0.5, DAYS[-40::2])),
                         "C": (["Charlie"], "USD", series(0.1, DAYS[:-30]))})
        rows = {"F": [row("Alpha", "A"), row("Charlie", "C")], "G": [row("Bravo", "B")]}
        chart = build([fund(), fund("G", 6)], rows, source, {})["charts"]["T"]
        self.assertEqual((chart["dates"][0], chart["dates"][-1], len(chart["dates"])), (DAYS[-367], DAYS[-1], 367))
        alpha, bravo = chart["stocks"]
        self.assertEqual((alpha["ticker"], len(alpha["closes"]), alpha["closes"][0], alpha["closes"][-1]), ("A", 367, 100, 120))
        self.assertEqual((bravo["company"], len(bravo["closes"]), bravo["closes"][-2:]), ("Bravo", 40, [150, 150]))

    def test_a_sector_fund_keeps_10_leaders_from_its_30_largest(self):
        # The 10 biggest gainers are the smallest holdings, below the 30 that count.
        source = Source({f"S{i}": ([f"Firm{i} Corp"], "USD", series(0.5 if i >= 30 else 0.2)) for i in range(40)})
        rows = [row(f"Firm{i} Corp", f"S{i}", (40 - i) / 1000) for i in range(40)]
        top = build(reference_funds({"reference": [{"ticker": "XLV"}]}), {"XLV": rows}, source, {})["funds"]["XLV"]["periods"]["6m"]["top"]
        self.assertEqual((CHART_POOL, len(top), {s["return"] for s in top}), (30, 10, {0.2}))

    def test_steady_ranks_five_periods_ahead_before_four(self):
        stock = lambda name, *gaps: {"name": name, "gaps": list(gaps)}
        out = steady([stock("Four", .9, .9, .9, .9, -.1), stock("Young", .1, .1, .1, .1, None), stock("Five", .1, .1, .1, .1, .1),
                      stock("Three", 9, 9, 9, 0, -1), stock("Best", .2, .2, .2, .2, .2)])
        self.assertEqual((out["count"], [(s["name"], s["average"]) for s in out["top"]]), (4, [("Best", .2), ("Five", .1), ("Four", .7), ("Young", .1)]))

    def test_a_stock_trading_past_the_funds_last_day_is_cut_there_and_a_suspended_one_is_left_out(self):
        later = series(0.2) + [{"date": (date.fromisoformat(DAYS[-1]) + timedelta(days=1)).isoformat(), "adjusted_close": 300}]
        source = Source({"A": (["Alpha"], "USD", later), "B": (["Bravo"], "USD", series(0.9, DAYS[:-30]))})
        month = build([fund()], {"F": [row("Alpha", "A"), row("Bravo", "B")]}, source, {})["funds"]["F"]["periods"]["1m"]
        self.assertEqual([(s["ticker"], s["return"]) for s in month["top"]], [("A", 0.2)])
        self.assertEqual(month["priced"], 1)

    def test_a_break_in_the_price_history_hides_the_periods_that_span_it(self):
        broken = [{**p, "adjusted_close": p["adjusted_close"] / (10 if i < 400 else 1)} for i, p in enumerate(series(0.2))]
        periods = build([fund()], {"F": [row("Alpha", "A")]}, Source({"A": (["Alpha"], "USD", broken)}), {})["funds"]["F"]["periods"]
        self.assertEqual((periods["1m"]["priced"], periods["1y"]["priced"]), (1, 0))
        self.assertEqual(periods["1m"]["top"][0]["gaps"][-1], None)

    def test_top_five_funds_each_stock_fetched_once_and_overrides_skip_the_name_check(self):
        funds = [fund(f"F{i}", rank=i) for i in range(1, 7)] + [{"ticker": "X", "status": "Too small", "rank": None}]
        source = Source({"ZZZ": (["Something else"], "USD", series(0.2))})
        result = build(funds, {f["ticker"]: [row("Alpha", "A")] for f in funds}, source, {"Alpha": "ZZZ"})
        self.assertEqual(sorted(result["funds"]), ["F1", "F2", "F3", "F4", "F5"])
        self.assertEqual(source.calls, ["ZZZ"])

    def test_pool_sums_share_classes_and_keeps_the_largest(self):
        rows = [row(f"S{i}", f"S{i}", 0.001) for i in range(60)] + [
            row("Alphabet", "GOOGL", 0.04) | {"company": "g"}, row("Alphabet C", "GOOG", 0.03) | {"company": "g"}, row("Cash", None) | {"company": None}]
        self.assertEqual(len(pool(rows)), POOL)
        self.assertEqual(pool(rows)[0][1:3], ["Alphabet", "GOOGL"])
        self.assertAlmostEqual(pool(rows)[0][3], 0.07)


if __name__ == "__main__":
    unittest.main()
