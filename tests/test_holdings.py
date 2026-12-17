from datetime import date
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

import yaml

from pipeline.__main__ import ROOT, run, write_json
from pipeline.report import holdings_section
from pipeline.sources.stub import Stub
from pipeline.holdings import match_companies, normalize, refresh, top_holdings
from pipeline.sources.issuers import PARSERS, fetch
from pipeline.sources.issuers.ark import parse_ark
from pipeline.sources.issuers.defiance import parse_defiance
from pipeline.sources.issuers.firsttrust import parse_firsttrust
from pipeline.sources.issuers.globalx import parse_globalx
from pipeline.sources.issuers.ids import identifiers
from pipeline.sources.issuers.invesco import parse_invesco
from pipeline.sources.issuers.ishares import parse_ishares
from pipeline.sources.issuers.ids import spreadsheet_code
from pipeline.sources.yahoo import top10
from pipeline.sources.issuers.kraneshares import parse_kraneshares
from pipeline.sources.issuers.roundhill import parse_roundhill
from pipeline.sources.issuers.select import parse_select
from pipeline.sources.issuers.sprott import parse_sprott
from pipeline.sources.issuers.ssga import parse_ssga
from pipeline.sources.issuers.tema import parse_tema
from pipeline.sources.issuers.themes import parse_themes
from pipeline.sources.issuers.vaneck import parse_vaneck

FIXTURES = ROOT / "tests/fixtures"
DIRECTORY = "Symbol|Security Name|ETF|Test Issue\nAAA|Example Semiconductor ETF|Y|N\nBBB|Other Chip ETF|Y|N\n"


class ParserTests(unittest.TestCase):
    def test_ishares_file_with_type_column(self):
        # Real file downloaded 2026-10-17 from the IDEF fund page (layout with a "Type" column).
        parsed = parse_ishares((FIXTURES / "ishares_IDEF_2026-10-15.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-15")
        rows = parsed["holdings"]
        self.assertEqual(len(rows), 168)
        self.assertEqual(rows[0], {"name": "RTX", "ticker": "RTX", "asset_type": "Equity", "weight": 0.0522, "location": "United States"})
        airbus = next(r for r in rows if r["name"] == "AIRBUS GROUP")
        self.assertEqual((airbus["ticker"], airbus["weight"], airbus["location"]), ("AIR", 0.0211, "France"))
        # Cash and futures rows are kept as published, with their asset type.
        self.assertEqual(rows[-1], {"name": "S&P500 EMINI DEC 26", "ticker": "ESZ6", "asset_type": "Futures", "weight": 0.0})
        self.assertIn({"name": "EUR CASH", "ticker": "EUR", "asset_type": "Cash", "weight": 0.0, "location": "European Union"}, rows)

    def test_ishares_file_without_type_column(self):
        parsed = parse_ishares((FIXTURES / "ishares_ITA_2026-10-15.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-15")
        self.assertEqual(parsed["holdings"][0], {"name": "GE AEROSPACE", "ticker": "GE", "asset_type": "Equity", "weight": 0.2096, "location": "United States"})
        self.assertEqual(parsed["holdings"][-1]["asset_type"], "Futures")
        self.assertEqual(len(parsed["holdings"]), 54)

    def test_ishares_file_with_market_and_notional_weight(self):
        # IFRA layout: "Market Weight" (share of net assets, what SPEC 4.1 wants) and "Notional Weight", no "Weight (%)".
        parsed = parse_ishares((FIXTURES / "ishares_IFRA_2026-10-15.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["holdings"][0], {"name": "UNION PACIFIC", "ticker": "UNP", "asset_type": "Equity", "weight": 0.0416, "location": "United States"})
        self.assertEqual(len(parsed["holdings"]), 168)

    def test_themes_csv_splits_cusip_and_sedol_and_skips_placeholders(self):
        # Real NATO file downloaded 2026-10-17. Its `date` (2026-10-19, a Monday) is the next trade date: holdings are as of Friday.
        parsed = parse_themes((FIXTURES / "themes_NATO_2026-10-17.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = {r["name"]: r for r in parsed["holdings"]}
        self.assertEqual(len(parsed["holdings"]), 98)
        self.assertEqual(rows["AIRBUS GROUP SE"], {"name": "AIRBUS GROUP SE", "ticker": "AIR FP", "asset_type": "Equity", "weight": 0.0663, "sedol": "4012250", "location": "France"})
        self.assertEqual(rows["Archer Aviation Inc"]["cusip"], "03945R102")
        self.assertNotIn("sedol", rows["Archer Aviation Inc"])
        for name in ("EURO", "Cash & Other", "First American Treasury Obligations Fund 01/01/2040"):
            self.assertNotEqual(rows[name]["asset_type"], "Equity")
        for r in parsed["holdings"]:
            self.assertFalse({"cusip", "sedol", "isin"} & set(r) and r["asset_type"] != "Equity", r)
            for field in ("cusip", "sedol"):
                self.assertTrue(field not in r or (r[field].isalnum() and not r[field].startswith("CASH")), r)

    def test_select_json(self):
        # Real EUAD data from the Select Funds API, 2026-10-17. Weights are percents; the API has no asset class or country.
        parsed = parse_select((FIXTURES / "select_EUAD_2026-10-17.json").read_text())
        self.assertEqual(parsed["as_of"], "2026-10-15")
        self.assertEqual(len(parsed["holdings"]), 22)
        self.assertEqual(parsed["holdings"][1], {"name": "SAFRAN SA-UNSPON ADR", "ticker": "SAFRY", "asset_type": "Equity", "weight": 0.19359, "cusip": "786584102"})
        self.assertAlmostEqual(sum(h["weight"] for h in parsed["holdings"]), 1.0, places=3)

    def test_identifiers_reject_placeholders(self):
        self.assertEqual(identifiers("N0280G100"), {"cusip": "N0280G100"})  # CINS (foreign) uses the CUSIP check digit
        self.assertEqual(identifiers("4012250"), {"sedol": "4012250"})
        for placeholder in ("CASHEUR", "X9USDGSFT", "BREADUMMY", "-", "", None, "Cash&Other", "BNYMLEND"):
            self.assertEqual(identifiers(placeholder), {}, placeholder)

    def test_globalx_csv(self):
        # Real BOTZ file (assets.globalxetfs.com/funds/holdings/botz_full-holdings_20261016.csv). No asset type or country column.
        parsed = parse_globalx((FIXTURES / "globalx_BOTZ_2026-10-16.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = parsed["holdings"]
        self.assertEqual(len(rows), 85)
        self.assertEqual(rows[0], {"name": "INTUITIVE SURGICAL INC", "ticker": "ISRG", "asset_type": "Equity", "weight": 0.0949, "sedol": "2871301"})
        self.assertEqual(rows[1]["ticker"], "6954 JP")
        cash = [r for r in rows if r["asset_type"] != "Equity"]
        self.assertEqual({r["name"] for r in cash}, {"CASH", "BRITISH STERLING POUND", "JAPANESE YEN", "OTHER PAYABLE & RECEIVABLES", "NASDAQ 100 E-MINI DEC26"})
        self.assertTrue(all("sedol" not in r and (r["ticker"] is None) == (r["asset_type"] == "Cash") for r in cash))
        self.assertEqual(next(r for r in cash if r["name"] == "JAPANESE YEN")["weight"], 0.0)
        future = next(r for r in rows if r["name"] == "NASDAQ 100 E-MINI DEC26")
        self.assertEqual((future["asset_type"], "sedol" in future), ("Other", False))

    def test_dated_url_walks_back_to_the_latest_file(self):
        text = (FIXTURES / "globalx_BOTZ_2026-10-16.csv").read_text(encoding="utf-8-sig")
        asked = []

        def get(url):  # Saturday and Friday-only: the 17th has no file
            asked.append(url)
            if "20261016" not in url:
                raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
            return text

        source = {"parser": "globalx", "url": "https://x/botz_{date}.csv"}
        self.assertEqual(fetch(source, get, today=date(2026, 10, 17))["as_of"], "2026-10-16")
        self.assertEqual(asked, ["https://x/botz_20261017.csv", "https://x/botz_20261016.csv"])
        with self.assertRaises(ValueError):
            fetch(source, lambda url: (_ for _ in ()).throw(urllib.error.HTTPError(url, 404, "", {}, None)), today=date(2026, 10, 17))

    def test_select_cash_and_swap_rows_are_not_equity(self):
        # Real FOTO data: 80.6% cash, and swaps as RECV (positive) / PAYB (negative) legs. The API gives no asset class.
        rows = parse_select((FIXTURES / "select_FOTO_2026-10-18.json").read_text())["holdings"]
        by_name = {r["name"]: r for r in rows}
        self.assertEqual(by_name["CASH AND CASH EQUIVALENTS"]["asset_type"], "Cash")
        self.assertEqual(by_name["RECV FOTO TRS LITE EQ"]["asset_type"], "Swap")
        self.assertEqual(by_name["PAYB FOTO TRS LITE EQ"]["asset_type"], "Swap")
        self.assertEqual(by_name["THE LADDERED T-BILL ETF"]["asset_type"], "Other")
        self.assertEqual(by_name["LUMENTUM HOLDINGS INC"]["asset_type"], "Equity")
        self.assertEqual([r["name"] for r in rows if r["asset_type"] == "Equity"][:2], ["LUMENTUM HOLDINGS INC", "IPG PHOTONICS CORP"])

    def test_every_parser_keeps_cash_swaps_and_negative_rows_out_of_equity(self):
        # Audit over all real fixtures: an Equity row has weight >= 0 and, except where the file itself names the asset class
        # (iShares, Invesco, VanEck) or carries no ids for foreign stocks (Tema), a valid identifier.
        files = {"ishares": ["ishares_IDEF_2026-10-15.csv", "ishares_ITA_2026-10-15.csv", "ishares_IFRA_2026-10-15.csv"], "themes": ["themes_NATO_2026-10-17.csv"],
                 "select": ["select_EUAD_2026-10-17.json", "select_FOTO_2026-10-18.json"], "globalx": ["globalx_BOTZ_2026-10-16.csv"],
                 "firsttrust": ["firsttrust_GRID_2026-10-16.html"], "ark": ["ark_ARKW_2026-10-06.csv"], "tema": ["tema_DISK_2026-10-16.csv"],
                 "defiance": ["defiance_QTUM_2026-10-17.html"], "sprott": ["sprott_COPJ_2026-10-16.html"], "invesco": ["invesco_PPA_2026-10-16.json"], "kraneshares": ["kraneshares_AGIX_2026-12-16.csv"]}
        for parser, names in files.items():
            for name in names:
                for r in PARSERS[parser]((FIXTURES / name).read_text(encoding="utf-8-sig"))["holdings"]:
                    if r["asset_type"] == "Equity":
                        self.assertGreaterEqual(r["weight"], 0, (name, r))
                        if parser not in ("ishares", "invesco", "tema"):
                            self.assertTrue({"cusip", "sedol", "isin"} & set(r), (name, r))

    def test_negative_weight_row_is_never_equity(self):
        source = {"parser": "tema", "url": "https://x/t.csv"}
        text = "holdings_date,ticker,cusip,proper_name,shares,market_value,percent_of_nav,is_cash,country,sector\n2026-10-16,ABC,,ABC CORP,1,1,-0.01,0,Japan,\n2026-10-16,DEF,,DEF CORP,1,1,1.01,0,Japan,\n"
        self.assertEqual([h["asset_type"] for h in fetch(source, lambda url: text)["holdings"]], ["Other", "Equity"])

    def test_roundhill_shared_file_is_downloaded_once_per_run(self):
        text = (FIXTURES / "roundhill_DRAM_METV_2026-10-16.csv").read_text(encoding="utf-8-sig")
        asked = []
        get = lambda url: asked.append(url) or text
        memo = {}
        for account in ("DRAM", "METV"):
            fetch({"parser": "roundhill", "args": {"account": account}, "url": "https://x/f_{mdy}.csv"}, get, today=date(2026, 10, 17), memo=memo)
        self.assertEqual(len(asked), 1)

    def test_xlsx_parsers_get_bytes(self):
        data = (FIXTURES / "ssga_XHE_2026-10-15.xlsx").read_bytes()
        self.assertEqual(fetch({"parser": "ssga", "url": "https://x/xhe.xlsx"}, lambda url, raw=False: data if raw else None)["as_of"], "2026-10-15")

    def test_firsttrust_page(self):
        # Real GRID holdings page (ftportfolios.com/retail/etf/EtfHoldings.aspx?Ticker=GRID); the table is in the HTML.
        parsed = parse_firsttrust((FIXTURES / "firsttrust_GRID_2026-10-16.html").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = parsed["holdings"]
        self.assertEqual(rows[0], {"name": "Quanta Services, Inc.", "ticker": "PWR", "asset_type": "Equity", "weight": 0.0869, "cusip": "74762E102"})
        self.assertAlmostEqual(sum(r["weight"] for r in rows), 1.0, places=2)
        cash = [r for r in rows if r["asset_type"] != "Equity"]
        self.assertTrue(cash and all(r["asset_type"] == "Cash" and "cusip" not in r for r in cash))
        self.assertTrue(all(r["ticker"] and not r["ticker"].startswith("$") for r in rows if r["asset_type"] == "Equity"))

    def test_ark_csv(self):
        # Real ARKW file. ARK's own date was 2026-10-06 when downloaded on 2026-10-17, so as_of is the file's date, not today.
        parsed = parse_ark((FIXTURES / "ark_ARKW_2026-10-06.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-06")
        rows = parsed["holdings"]
        self.assertEqual(len(rows), 43)
        self.assertEqual(rows[0], {"name": "TESLA INC", "ticker": "TSLA", "asset_type": "Equity", "weight": 0.0751, "cusip": "88160R101"})
        by_name = {r["name"]: r for r in rows}
        self.assertEqual(by_name["3IQ ETHER STAKING ETF"]["sedol"], "BQ84B35")
        # No ticker means money market or warrant: not an Equity row. Placeholder ids (X9USDGSFT, BREADUMMY) are dropped.
        for name in ("GOLDMAN FS TRSY OBLIG INST 468", "BRERA HOLDINGS PLC WTS"):
            self.assertEqual((by_name[name]["asset_type"], "cusip" in by_name[name], "sedol" in by_name[name]), ("Other", False, False))

    def test_tema_csv(self):
        # Real DISK file (temaetfs.com/hubfs/Website/Holdings/DISK-holdings-10162026.csv). percent_of_nav is already a fraction.
        parsed = parse_tema((FIXTURES / "tema_DISK_2026-10-16.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = {r["name"]: r for r in parsed["holdings"]}
        self.assertEqual(rows["SANDISK CORP"], {"name": "SANDISK CORP", "ticker": "SNDK", "asset_type": "Equity", "weight": 0.188, "cusip": "80004C200", "location": "United States"})
        self.assertEqual(rows["KIOXIA HOLDINGS CORP"]["location"], "Japan")  # foreign stock: no CUSIP, still a stock
        self.assertNotIn("cusip", rows["KIOXIA HOLDINGS CORP"])
        swap = rows["CHANGXIN MEMORY TECHNOLOGIES-SWAP-MREX-L"]
        self.assertEqual((swap["asset_type"], "cusip" in swap), ("Swap", False))  # swap code is not an identifier
        self.assertEqual(rows["CASH & CASH EQUIVALENTS"]["asset_type"], "Cash")
        self.assertAlmostEqual(sum(r["weight"] for r in parsed["holdings"]), 1.0, places=3)

    def test_vistashares_csv(self):
        # Real AIS file (vistashares.com/etf/ais/holdings.csv). No asset class or ids: cash, money market and currency told apart by ticker.
        parsed = PARSERS["vistashares"]((FIXTURES / "vistashares_AIS_2026-11-20.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-11-20")
        rows = {r["name"]: r for r in parsed["holdings"]}
        self.assertEqual(rows["SK hynix Inc"], {"name": "SK hynix Inc", "ticker": "000660 KS", "asset_type": "Equity", "weight": 0.0818})
        self.assertEqual(rows["Cash & Other"]["asset_type"], "Cash")
        self.assertEqual(rows["NEW TAIWAN DOLLAR"]["asset_type"], "Cash")
        self.assertEqual(rows["First American Government Obligations Fund 12/01/2031"]["asset_type"], "Money Market")
        self.assertEqual(sum(r["asset_type"] != "Equity" for r in parsed["holdings"]), 3)
        self.assertAlmostEqual(sum(r["weight"] for r in parsed["holdings"]), 1.0, places=2)

    def test_roundhill_shared_file_picks_one_fund(self):
        # Real Roundhill file for 2026-10-16 (rows of DRAM and METV kept). Dated with the next trade date, 10/19, so as_of is Friday.
        text = (FIXTURES / "roundhill_DRAM_METV_2026-10-16.csv").read_text(encoding="utf-8-sig")
        parsed = parse_roundhill(text, "DRAM")
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = {r["name"]: r for r in parsed["holdings"]}
        self.assertEqual(len(parsed["holdings"]), 25)
        self.assertEqual(next(r for r in parsed["holdings"] if r["ticker"] == "000660 KS"), {"name": "SK hynix Inc", "ticker": "000660 KS", "asset_type": "Equity", "weight": 0.1484, "sedol": "6450267"})
        self.assertEqual(rows["SK HYNIX INC-SWAP-GOLD-L"]["asset_type"], "Swap")  # the swap's code is "6450267 TRS ..."; no identifier
        self.assertEqual(rows["United States Treasury Bill 12/03/2026"]["asset_type"], "Treasury")
        self.assertEqual(rows["First American Government Obligations Fund 12/01/2031"]["asset_type"], "Money Market")
        self.assertEqual((rows["CHINESE YUAN"]["asset_type"], rows["Cash & Other"]["asset_type"], rows["Cash & Other"]["weight"]), ("Cash", "Cash", -0.4867))
        self.assertTrue(all(not {"cusip", "sedol"} & set(r) for r in rows.values() if r["asset_type"] != "Equity"))
        self.assertEqual(len(parse_roundhill(text, "METV")["holdings"]), 32)

    def test_defiance_page(self):
        # Real QTUM page, 2026-10-17. It says "as of 10/19/2026" (Monday, the next trade date), so as_of is Friday 10/16.
        parsed = parse_defiance((FIXTURES / "defiance_QTUM_2026-10-17.html").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = parsed["holdings"]
        self.assertEqual(len(rows), 90)
        self.assertEqual(rows[0], {"name": "Global Unichip Corp", "ticker": "3443 TT", "asset_type": "Equity", "weight": 0.0227, "sedol": "B056381"})
        self.assertEqual(rows[1]["cusip"], "N14506104")
        cash = {r["name"]: r for r in rows if r["asset_type"] != "Equity"}
        self.assertEqual(set(cash), {"Cash & Other", "Euro", "New Taiwan Dollar"})
        self.assertTrue(all(r["asset_type"] == "Cash" and not {"cusip", "sedol"} & set(r) for r in cash.values()))
        self.assertEqual(cash["New Taiwan Dollar"]["weight"], -0.0001)

    def test_sprott_page_with_embedded_csv(self):
        # Real COPJ fund page: the holdings CSV is a data: link named COPJ-holdings-10-16-2026.csv.
        parsed = parse_sprott((FIXTURES / "sprott_COPJ_2026-10-16.html").read_text(encoding="utf-8-sig"))
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = parsed["holdings"]
        self.assertEqual(len(rows), 69)
        self.assertEqual(rows[0], {"name": "Minsur SA", "ticker": "MINSURI1", "asset_type": "Equity", "weight": 0.0537, "sedol": "2595797"})
        self.assertEqual(rows[-1] if rows[-1]["asset_type"] == "Cash" else next(r for r in rows if r["asset_type"] == "Cash"),
                         {"name": "Cash Equivalent", "ticker": None, "asset_type": "Cash", "weight": 0.0051})

    def test_ssga_xlsx(self):
        # Real XHE file (ssga.com/library-content/products/fund-data/etfs/us/holdings-daily-us-en-xhe.xlsx).
        parsed = parse_ssga((FIXTURES / "ssga_XHE_2026-10-15.xlsx").read_bytes())
        self.assertEqual(parsed["as_of"], "2026-10-15")
        rows = {r["name"]: r for r in parsed["holdings"]}
        self.assertEqual(len(parsed["holdings"]), 75)
        self.assertEqual(rows["ALPHATEC HOLDINGS INC"], {"name": "ALPHATEC HOLDINGS INC", "ticker": "ATEC", "asset_type": "Equity", "weight": 0.01920431,
                                                         "cusip": "02081G201", "sedol": "BD60BG7"})
        # Money market fund, cash and CVRs carry State Street's own codes; none is an identifier or an Equity row.
        for name in ("SSI US GOV MONEY MARKET CLASS", "US DOLLAR", "CONTRA PARAGON 28 INC", "TPG INC"):
            self.assertEqual((rows[name]["asset_type"], "cusip" in rows[name]), ("Other", False), name)
        self.assertEqual(rows["TPG INC"]["weight"], 1.77e-6)  # "1.77E-4" percent

    def test_amplify_file_uses_the_roundhill_parser(self):
        # Real Amplify file (rows of HACK and AIVC kept), dated the next trade date, 12/17.
        text = (FIXTURES / "amplify_HACK_AIVC_2026-12-16.csv").read_text(encoding="utf-8-sig")
        parsed = parse_roundhill(text, "HACK")
        self.assertEqual(parsed["as_of"], "2026-12-16")
        types = {r["name"]: r["asset_type"] for r in parsed["holdings"]}
        self.assertEqual((types["Broadcom Inc"], types["Cash & Other"]), ("Equity", "Cash"))
        self.assertEqual(types["Invesco Government & Agency Portfolio 12/31/2031"], "Money Market")
        self.assertAlmostEqual(sum(r["weight"] for r in parsed["holdings"]), 1, delta=0.002)

    def test_kraneshares_csv(self):
        # Real AGIX file: private shares, currencies and cash have no identifier and are not Equity.
        text = (FIXTURES / "kraneshares_AGIX_2026-12-16.csv").read_text(encoding="utf-8-sig")
        parsed = parse_kraneshares(text)
        self.assertEqual(parsed["as_of"], "2026-12-16")
        rows = {r["name"]: r for r in parsed["holdings"]}
        self.assertEqual(rows["META PLATFORMS INC"], {"name": "META PLATFORMS INC", "ticker": "META", "asset_type": "Equity", "weight": 0.0529, "isin": "US30303M1027"})
        for name in ("ANTHROPIC PBC PRE-IPO SHARES", "JAPANESE YEN", "Cash"):
            self.assertEqual(rows[name]["asset_type"], "Other", name)
        asked = []
        fetch({"parser": "kraneshares", "url": "https://x/{m_d_y}_agix.csv"}, lambda url: asked.append(url) or text, today=date(2026, 12, 16))
        self.assertEqual(asked, ["https://x/12_16_2026_agix.csv"])

    def test_single_fund_issuers(self):
        # Real files of 2026-12-16 (the ALPS, Harbor, Corgi and Bitwise ones cut down to the holdings). Expected: rows, total weight, one known
        # company's row, and rows that must not count as a position in a company.
        page = "Data as of 12/15/2026 <p>Data as of 12/16/2026. Holdings are subject to change.</p>"
        cases = [
            ("etc", "etc_NUKZ_2026-12-16.json", {}, 53, 1, ("CCJ", 0.0767), ["CASH & OTHER"]),
            ("proshares", "proshares_TOLZ_2026-12-16.csv", {}, 114, 1, ("ENB", 0.05515929), ["Net Other Assets (Liabilities)"]),
            ("advisorshares", "advisorshares_MSOS_2026-12-16.csv", {}, 21, 1, ("CURA", 0.2397), ["GREEN THUMB INDUSTRIES SWAP", "CASH", "Derivatives Collateral"]),
            ("flexshares", "flexshares_NFRA_2026-12-16.csv", {}, 211, 1, ("CNR", 0.030878), ["CASH", "JAPANESE YEN"]),
            ("strive", "strive_SHOC_2026-12-16.csv", {"page": page}, 32, 1, ("NVDA", 0.2), ["Cash & Other"]),
            ("strategas", "strategas_SAMT_2026-12-16.csv", {}, 35, 1, ("V", 0.037), ["Cash", "CANADIAN DOLLAR"]),
            ("mainmgt", "mainmgt_TMAT_2026-12-16.csv", {}, 87, 1, ("AMD US", 0.0194), ["US DOLLARS", "Receivables/Payables"]),
            ("wedbush", "wedbush_IVES_2026-12-16.json", {}, 31, 1, ("AVGO", 0.0557686536), ["DREYFUS TR & AG CSH MGMT-INS"]),
            ("roundhill", "procure_UFO_2026-12-16.csv", {"account": "UFO"}, 68, 1, ("BA", 0.0194), ["Cash & Other", "EURO"]),
            ("alps", "alps_ELFY_2026-12-16.json", {}, 5, None, ("ACM", 0.0133), []),
            ("harbor", "harbor_ANTW_2026-12-16.html", {}, 26, 1, ("WULF", 0.064), ["Cash and Other Assets Less Liabilities"]),
            ("corgi", "corgi_EUV_2026-12-16.html", {}, 41, 1, ("COHR", 0.0426), ["Cash & Other"]),
            ("bitwise", "bitwise_BITQ_2026-12-16.html", {}, 30, 1, ("COIN", 0.09139114944), []),
        ]
        for parser, name, args, count, total, (ticker, weight), not_equity in cases:
            with self.subTest(name):
                parsed = PARSERS[parser]((FIXTURES / name).read_text(encoding="utf-8-sig"), **args)
                rows = parsed["holdings"]
                self.assertEqual((parsed["as_of"], len(rows)), ("2026-12-16", count))
                if total:
                    self.assertAlmostEqual(sum(r["weight"] for r in rows), total, delta=0.002)
                self.assertEqual([(r["asset_type"], r["weight"]) for r in rows if r["ticker"] == ticker], [("Equity", weight)])
                types = {r["name"]: r["asset_type"] for r in rows}
                for other in not_equity:
                    self.assertNotEqual(types[other], "Equity", other)

    def test_spreadsheet_damaged_codes(self):
        self.assertEqual(spreadsheet_code("97023105"), ({"cusip": "097023105"}, True))  # Boeing
        self.assertEqual(spreadsheet_code("7.55E+105"), ({}, True))  # RTX 75513E101: lost, but still a security
        for cash in ("Cash&Other", "CASHTWD", "USD", ""):
            self.assertEqual(spreadsheet_code(cash), ({}, False), cash)

    def test_link_source_follows_the_page(self):
        text = (FIXTURES / "procure_UFO_2026-12-16.csv").read_text(encoding="utf-8-sig")
        pages = {"https://x/ufo/": '<a href="/f/UFO-1.csv">here</a>', "https://x/f/UFO-1.csv": text}
        source = {"parser": "roundhill", "args": {"account": "UFO"}, "url": "https://x/ufo/", "link": 'href="([^"]*UFO-[^"]*)"'}
        self.assertEqual(fetch(source, pages.__getitem__)["as_of"], "2026-12-16")

    def test_yahoo_top10_is_kept_apart_from_full_holdings(self):
        rows = top10({"holdings": [{"symbol": "ASML.AS", "holdingName": "ASML Holding NV", "holdingPercent": {"raw": 0.05}},
                                   {"symbol": "FGXXX", "holdingName": "First American Government Obligs X", "holdingPercent": {"raw": 0.04}},
                                   {"symbol": "0788.HK", "holdingName": "China Tower Corp Ltd Ordinary Shares - Class H", "holdingPercent": {"raw": 0.03}}]})
        self.assertEqual([(r["name"], r["ticker"], r["asset_type"]) for r in rows],
                         [("ASML Holding NV", "ASML AS", "Equity"), ("First American Government Obligs X", "FGXXX", "Other"), ("China Tower Corp Ltd", "0788 HK", "Equity")])
        funds = [{"ticker": "BOTZ", "status": "Eligible"}, {"ticker": "CHPS", "status": "Eligible"}, {"ticker": "TINY", "status": "Too small"}]
        source = {"BOTZ": {"parser": "globalx", "url": "https://x/a.csv"}}
        text = (FIXTURES / "globalx_BOTZ_2026-10-16.csv").read_text(encoding="utf-8-sig")
        written = []
        refresh(funds, Path("/nonexistent"), source, [], lambda url: text, lambda path, data: written.append(path.stem),
                top10={"BOTZ": rows, "CHPS": rows, "TINY": rows})
        self.assertEqual(written, ["BOTZ"])
        self.assertNotIn("partial_holdings", funds[0])
        self.assertNotIn("top_holdings", funds[1])
        self.assertEqual([h["name"] for h in funds[1]["partial_holdings"]], ["ASML Holding NV", "China Tower Corp Ltd"])
        self.assertNotIn("partial_holdings", funds[2])

    def test_same_ticker_and_first_word_is_one_company(self):
        files = [{"holdings": [row("ASML HOLDING ADR REPRESENTING", 0.1, ticker="ASML"), row("AIRBUS SE", 0.1, ticker="AIR")]},
                 {"holdings": [row("ASML Holding NV", 0.1, ticker="ASML US"), row("AAR CORP", 0.1, ticker="AIR")]}]
        match_companies(files, [])
        (asml_a, airbus), (asml_b, aar) = ([h["company"] for h in f["holdings"]] for f in files)
        self.assertEqual(asml_a, asml_b)
        self.assertNotEqual(airbus, aar)

    def test_vaneck_xlsx(self):
        # Real SMH file (vaneck.com/us/en/etf/equity/smh/holdings/download/xlsx/). Identifier column is FIGI: not emitted.
        parsed = parse_vaneck((FIXTURES / "vaneck_SMH_2026-10-15.xlsx").read_bytes())
        self.assertEqual(parsed["as_of"], "2026-10-15")
        rows = parsed["holdings"]
        self.assertEqual(len(rows), 27)
        self.assertEqual(rows[0], {"name": "Nvidia Corp", "ticker": "NVDA", "asset_type": "Equity", "weight": 0.2006})
        self.assertEqual([(r["name"], r["asset_type"], r["ticker"]) for r in rows[-2:]], [("USD CASH", "Cash", None), ("Other/Cash", "Cash", None)])
        self.assertEqual(rows[-1]["weight"], -0.0001)

    def test_invesco_json(self):
        # Real PPA data from dng-api.invesco.com (cusip 46137V100). `effectiveDate` is the next day; `effectiveBusinessDate` is the data date.
        parsed = parse_invesco((FIXTURES / "invesco_PPA_2026-10-16.json").read_text())
        self.assertEqual(parsed["as_of"], "2026-10-16")
        rows = parsed["holdings"]
        self.assertEqual(rows[0], {"name": "RTX Corp", "ticker": "RTX", "asset_type": "Equity", "weight": 0.09311995, "cusip": "75513E101"})
        types = {r["name"]: r["asset_type"] for r in rows}
        self.assertEqual(types["Invesco Government & Agency Portfolio"], "Money Market Fund, Taxable")  # HTML entity decoded, not Equity
        self.assertEqual(types["CME E Mini Industrial Select Sector Futures"], "Index Future")
        self.assertEqual(types["CASH & EQUIVALENTS"], "Currency")
        self.assertTrue(all(("cusip" not in r) for r in rows if r["asset_type"] != "Equity"))
        self.assertEqual(next(r for r in rows if r["name"] == "USD Pending Dividends")["weight"], 0.0)  # null weight

    def test_real_nato_and_euad_share_airbus_and_bae(self):
        files = [{"holdings": parse_themes((FIXTURES / "themes_NATO_2026-10-17.csv").read_text())["holdings"]},
                 {"holdings": parse_select((FIXTURES / "select_EUAD_2026-10-17.json").read_text())["holdings"]}]
        match_companies(files, [])
        nato, euad = ({h["name"]: h["company"] for h in f["holdings"]} for f in files)
        self.assertEqual(nato["AIRBUS GROUP SE"], euad["AIRBUS GROUP SE"])
        self.assertEqual(nato["BAE Systems PLC"], euad["BAE SYSTEMS PLC -SPON ADR"])


def row(name, weight, **ids):
    return {"name": name, "ticker": ids.pop("ticker", None), "asset_type": ids.pop("asset_type", "Equity"), "weight": weight, **ids}


# Rows as published on 2026-10-17: NATO (Themes CSV) holds local listings, EUAD (Select / Tuttle) holds ADRs.
NATO = {"ticker": "NATO", "holdings": [row("AIRBUS GROUP SE", 0.0663, sedol="4012250", location="France"), row("BAE Systems PLC", 0.0415, sedol="0263494", location="United Kingdom"),
                                       row("LEONARDO-FINMECCANICA SPA", 0.0119), row("Astronics Corp", 0.0009), row("Astronics Corp", 0.0002),
                                       row("Boeing Co/The", 0.0728), row("EURO", 0.0, asset_type="Cash")]}
EUAD = {"ticker": "EUAD", "holdings": [row("AIRBUS GROUP SE", 0.181428, cusip="N0280G100"), row("BAE SYSTEMS PLC -SPON ADR", 0.107434, cusip="05523R107"),
                                       row("Leonardo SpA", 0.036448), row("SAFRAN SA-UNSPON ADR", 0.19359)]}


class MatchingTests(unittest.TestCase):
    def keys(self, *files, aliases=()):
        match_companies(files, list(aliases))
        return [{h["name"]: h["company"] for h in f["holdings"]} for f in files]

    def test_local_listing_and_adr_are_one_company(self):
        nato, euad = self.keys(NATO, EUAD)
        self.assertEqual(nato["BAE Systems PLC"], euad["BAE SYSTEMS PLC -SPON ADR"])
        self.assertEqual(nato["AIRBUS GROUP SE"], euad["AIRBUS GROUP SE"])
        self.assertNotEqual(nato["Boeing Co/The"], euad["SAFRAN SA-UNSPON ADR"])
        self.assertIsNone(nato["EURO"])  # non-equity rows are left out of matching

    def test_identifier_then_alias(self):
        a = {"ticker": "A", "holdings": [row("Alphabet Inc Class A", 0.1, isin="US02079K3059")]}
        b = {"ticker": "B", "holdings": [row("GOOGLE", 0.1, isin="US02079K3059")]}
        (ka,), (kb,) = (list(k.values()) for k in self.keys(a, b))
        self.assertEqual(ka, kb)
        nato, euad = self.keys(NATO, EUAD)
        self.assertNotEqual(nato["LEONARDO-FINMECCANICA SPA"], euad["Leonardo SpA"])
        nato, euad = self.keys(NATO, EUAD, aliases=[{"names": ["Leonardo SpA", "Leonardo-Finmeccanica SpA"]}])
        self.assertEqual(nato["LEONARDO-FINMECCANICA SPA"], euad["Leonardo SpA"])

    def test_same_name_in_different_countries_is_not_merged(self):
        # Siemens AG (Germany) and Siemens Ltd (its separately listed Indian subsidiary) both normalize to "siemens".
        de = {"ticker": "DE", "holdings": [row("Siemens AG", 0.05, isin="DE0007236101", location="Germany")]}
        india = {"ticker": "IN", "holdings": [row("Siemens Ltd", 0.04, isin="INE003A01024", location="India")]}
        bare = {"ticker": "X", "holdings": [row("SIEMENS", 0.01)]}  # no location: ambiguous, so merged with neither
        k_de, k_in, k_bare = (k[n] for k, n in zip(self.keys(de, india, bare), ("Siemens AG", "Siemens Ltd", "SIEMENS")))
        self.assertEqual(len({k_de, k_in, k_bare}), 3)

    def test_good_merges_survive_the_location_check(self):
        pairs = [
            (row("ALPHABET INC CLASS A", 0.04, isin="US02079K3059", location="United States"),
             row("ALPHABET INC CLASS C", 0.03, isin="US02079K1079", location="United States")),
            (row("TAIWAN SEMICONDUCTOR MANUFACTURING ADR", 0.08, location="Taiwan"),
             row("TAIWAN SEMICONDUCTOR MANUFACTURING", 0.09, location="Taiwan")),
            (row("Saab AB", 0.0106, sedol="BPXZH27", location="Sweden"), row("SAAB B", 0.01, location="Sweden")),
            (row("BAE Systems PLC", 0.0415, sedol="0263494", location="United Kingdom"),
             row("BAE SYSTEMS PLC -SPON ADR", 0.107434, cusip="05523R107")),  # EUAD publishes no country
        ]
        for a, b in pairs:
            ka, kb = self.keys({"ticker": "A", "holdings": [a]}, {"ticker": "B", "holdings": [b]})
            self.assertEqual(ka[a["name"]], kb[b["name"]], (a["name"], b["name"]))

    def test_never_merge_list(self):
        a = {"ticker": "A", "holdings": [row("Siemens AG", 0.05)]}
        b = {"ticker": "B", "holdings": [row("Siemens Ltd", 0.04)]}
        ka, kb = self.keys(a, b)  # no location data: names alone merge them
        self.assertEqual(ka["Siemens AG"], kb["Siemens Ltd"])
        match_companies([a, b], [], [{"names": ["Siemens AG", "Siemens Ltd"]}])
        self.assertNotEqual(a["holdings"][0]["company"], b["holdings"][0]["company"])

    def test_normalized_names(self):
        for a, b in [("PALANTIR TECHNOLOGIES CLASS A", "Palantir Technologies Inc"), ("Avio S.p.A.", "Avio SpA"),
                     ("TKMS AG+ CO KGAA NPV", "TKMS"), ("VIRGIN GALACTIC HOLDINGS INC SHS C", "Virgin Galactic Holdings Inc"),
                     ("ROLLS-ROYCE HOLDINGS-SP ADR", "Rolls-Royce Holdings PLC")]:
            self.assertEqual(normalize(a), normalize(b), (a, b))
        self.assertNotEqual(normalize("Rolls-Royce Holdings PLC"), normalize("Royce Holdings"))

    def test_top_holdings_sum_share_classes(self):
        match_companies([NATO], [])
        self.assertEqual(top_holdings(NATO), [{"name": "Boeing Co/The", "weight": 0.0728}, {"name": "AIRBUS GROUP SE", "weight": 0.0663},
                                              {"name": "BAE Systems PLC", "weight": 0.0415}])
        small = {"ticker": "S", "holdings": [row("Astronics Corp", 0.0009), row("Astronics Corp", 0.0002), row("X Inc", 0.001), row("Cash", 0.5, asset_type="Cash")]}
        match_companies([small], [])
        self.assertEqual(top_holdings(small), [{"name": "Astronics Corp", "weight": 0.0011}, {"name": "X Inc", "weight": 0.001}])


class RefreshTests(unittest.TestCase):
    def test_writes_files_fills_top_holdings_and_reuses_last_good(self):
        idef_url, ita_url = "https://issuer.test/idef.csv", "https://issuer.test/ita.csv"
        sources = {"IDEF": {"parser": "ishares", "url": idef_url}, "ITA": {"parser": "ishares", "url": ita_url},
                   "OFF": {"parser": "ishares", "url": "https://issuer.test/off.csv"}}
        texts = {idef_url: (FIXTURES / "ishares_IDEF_2026-10-15.csv").read_text(encoding="utf-8-sig"),
                 ita_url: (FIXTURES / "ishares_ITA_2026-10-15.csv").read_text(encoding="utf-8-sig")}
        requested = []

        def get(url):
            requested.append(url)
            return texts[url]

        funds = [{"ticker": "IDEF", "status": "Eligible"}, {"ticker": "ITA", "status": "Eligible"},
                 {"ticker": "NOSRC", "status": "Eligible"}, {"ticker": "OFF", "status": "Under $0.5M avg daily $ volume"}]
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            refresh(funds, out, sources, [], get, write_json)
            self.assertEqual(requested, [idef_url, ita_url])  # only eligible funds with a source are fetched
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["IDEF.json", "ITA.json"])
            idef = json.loads((out / "IDEF.json").read_text())
            self.assertEqual((idef["ticker"], idef["as_of"], idef["source"], idef["stale"]), ("IDEF", "2026-10-15", idef_url, False))
            self.assertEqual(len(idef["holdings"]), 168)  # every published row kept, cash and futures included
            self.assertEqual(funds[0]["top_holdings"], [{"name": "RTX", "weight": 0.0522}, {"name": "PALANTIR TECHNOLOGIES CLASS A", "weight": 0.0447},
                                                        {"name": "LOCKHEED MARTIN CORP", "weight": 0.0353}])
            self.assertEqual(funds[1]["top_holdings"][0], {"name": "GE AEROSPACE", "weight": 0.2096})
            # RTX is in both funds: same company key in both files.
            ita = json.loads((out / "ITA.json").read_text())
            key = lambda f: next(h["company"] for h in f["holdings"] if h["name"] == "RTX")
            self.assertEqual(key(idef), key(ita))
            self.assertNotIn("top_holdings", funds[2])  # no source: site shows "full holdings unavailable"

            def broken(url):
                if url == ita_url:
                    raise OSError("HTTP 503")
                return texts[url]
            funds = [{"ticker": "IDEF", "status": "Eligible"}, {"ticker": "ITA", "status": "Eligible"}]
            refresh(funds, out, sources, [], broken, write_json)
            ita = json.loads((out / "ITA.json").read_text())
            self.assertEqual((ita["stale"], ita["as_of"]), (True, "2026-10-15"))
            self.assertEqual(funds[1]["top_holdings"][0], {"name": "GE AEROSPACE", "weight": 0.2096})
            (out / "ITA.json").unlink()
            funds = [{"ticker": "ITA", "status": "Eligible"}]
            refresh(funds, out, sources, [], broken, write_json)  # no last good file: no holdings, no error
            self.assertNotIn("top_holdings", funds[0])
            self.assertFalse((out / "ITA.json").exists())

    def test_malformed_last_good_file_is_skipped(self):
        sources = {"ITA": {"parser": "ishares", "url": "https://issuer.test/ita.csv"},
                   "IDEF": {"parser": "ishares", "url": "https://issuer.test/idef.csv"}}
        idef = (FIXTURES / "ishares_IDEF_2026-10-15.csv").read_text(encoding="utf-8-sig")

        def get(url):
            if "ita" in url:
                raise OSError("HTTP 503")
            return idef
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            for bad in ("not json", '{"ticker": "ITA"}'):  # unparsable, and parsable but no holdings
                (out / "ITA.json").write_text(bad)
                funds = [{"ticker": "ITA", "status": "Eligible"}, {"ticker": "IDEF", "status": "Eligible"}]
                with self.assertLogs(level="WARNING"):
                    refresh(funds, out, sources, [], get, write_json)
                self.assertNotIn("top_holdings", funds[0])
                self.assertEqual(funds[1]["top_holdings"][0], {"name": "RTX", "weight": 0.0522})

    def test_bad_config_never_blocks_publishing(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / "bad.yaml").write_text("ITA: [unclosed\n")
            with patch("pipeline.holdings.SOURCES", path / "bad.yaml"), patch("pipeline.__main__.create", return_value=Stub()), \
                    self.assertLogs(level="WARNING") as logs:
                result = run({"data_source": "yahoo"}, path / "screen.json", path / "cache", DIRECTORY)
            self.assertTrue((path / "screen.json").exists())
            self.assertTrue(result["funds"])
            self.assertFalse(any("top_holdings" in f for f in result["funds"]))
            self.assertTrue(any("holdings" in line for line in logs.output), logs.output)

    def test_missing_sources_carry_a_reason_and_reach_the_report(self):
        sources = yaml.safe_load((ROOT / "config/holdings_sources.yaml").read_text())
        missing = yaml.safe_load((ROOT / "config/holdings_missing.yaml").read_text())
        self.assertFalse(set(sources) & set(missing))  # a fund with a source is not "missing"
        self.assertTrue(missing and all(isinstance(reason, str) and len(reason) > 20 for reason in missing.values()))
        ticker = next(iter(missing))
        screen = {"funds": [{"ticker": ticker, "status": "Eligible"}, {"ticker": "ITA", "status": "Eligible"}]}
        report = "\n".join(holdings_section(screen, {"ITA": {"as_of": "2026-10-16", "holdings": []}}, date(2026, 10, 17)))
        self.assertIn(f"- {ticker}: {missing[ticker]}", report)
        self.assertNotIn("- ITA", report)

    def test_config_parsers_exist(self):
        sources = yaml.safe_load((ROOT / "config/holdings_sources.yaml").read_text())
        links = json.loads((ROOT / "config/issuer_links.json").read_text())
        for ticker, source in sources.items():
            self.assertIn(source["parser"], PARSERS, ticker)
            self.assertTrue(source["url"].startswith("https://"), ticker)
        self.assertTrue(all("ishares.com" in links[t] for t, s in sources.items() if s["parser"] == "ishares" and t in links))
        overrides = yaml.safe_load((ROOT / "config/holding_aliases.yaml").read_text())
        self.assertEqual(set(overrides), {"aliases", "never_merge"})
        for entry in overrides["aliases"] + overrides["never_merge"]:
            self.assertTrue(entry["reason"] and len(entry["names"]) >= 2, entry)


if __name__ == "__main__":
    unittest.main()
