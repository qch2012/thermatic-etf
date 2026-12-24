from datetime import datetime, timezone
import html
import json
import math
import re
import urllib.error
from urllib.parse import quote, urlencode

from .http import Session


def raw(value):
    return value.get("raw") if isinstance(value, dict) else value


def day(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).date().isoformat()


def top10(module):
    """Yahoo `topHoldings` as holdings rows (SPEC 4.1). Yahoo gives no date. "2330.TW" → "2330 TW", so it can't look like a US ticker.
    Rows without a symbol and money market funds (5 letters ending XX) are not stocks."""
    rows = []
    for h in module.get("holdings") or []:
        symbol, weight = h.get("symbol") or "", raw(h.get("holdingPercent"))
        if isinstance(weight, (int, float)) and 0 < weight <= 1 and h.get("holdingName"):
            stock = symbol and not re.fullmatch(r"[A-Z]{3}XX", symbol)
            rows.append({"name": re.sub(r"\s+Ordinary Shares\b.*", "", h["holdingName"]), "ticker": symbol.replace(".", " ") or None,
                         "asset_type": "Equity" if stock else "Other", "weight": weight})
    return rows


def plain(value, cap=None):
    """Text without HTML tags, entities and control characters, or None."""
    if not isinstance(value, str):
        return None
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", html.unescape(re.sub(r"<[^>]+>", "", value))).strip()
    return (text[:cap].rstrip() + "…" if cap and len(text) > cap else text) or None


class Yahoo:
    def __init__(self):
        self.session = Session()
        self.crumb = None

    def history(self, ticker):
        data = json.loads(self.session.get(
            f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(ticker, safe='')}?range=5y&interval=1d"
        ))["chart"]
        if data.get("error"):
            raise ValueError(str(data["error"]))
        result = data["result"][0]
        quotes = result["indicators"]["quote"][0]
        adjusted = result["indicators"]["adjclose"][0]["adjclose"]
        prices = []
        for i, timestamp in enumerate(result.get("timestamp", [])):
            close, adj, volume = quotes["close"][i], adjusted[i], quotes["volume"][i]
            if all(isinstance(v, (int, float)) and math.isfinite(v) for v in (close, volume)) and close > 0 and volume >= 0:
                if not (isinstance(adj, (int, float)) and math.isfinite(adj) and adj > 0):
                    adj = None
                prices.append(dict(date=day(timestamp), close=close, adjusted_close=adj, volume=volume))
        return {"first_trade_date": day(result["meta"]["firstTradeDate"]), "prices": prices}

    def stock(self, symbol):
        """Two years of adjusted closes for a stock or exchange rate, with its currency and Yahoo's names for it (SPEC 6.8), and
        five years of daily candles for the Charts tab (6.9). Yahoo adjusts those for splits only; here for dividends too.
        Dates are the exchange's own: Sydney opens on the previous day in UTC."""
        data = json.loads(self.session.get(
            f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(symbol, safe='')}?range=5y&interval=1d"
        ))["chart"]
        if data.get("error"):
            raise ValueError(str(data["error"]))
        result = data["result"][0]
        meta = result["meta"]
        closes = result["indicators"]["adjclose"][0].get("adjclose") or []
        stamps = result.get("timestamp", [])
        days = [day(t + (meta.get("gmtoffset") or 0)) for t in stamps]
        recent = stamps[-1] - 731 * 86400 if stamps else 0
        quotes = result["indicators"]["quote"][0]
        candles = {}  # by day: Yahoo can repeat the last day, and the chart needs each day once
        for i, date in enumerate(days):
            ohlc = [quotes[k][i] for k in ("open", "high", "low", "close")] if quotes else [None]
            adjusted = closes[i] if closes else None
            if all(isinstance(v, (int, float)) and math.isfinite(v) and v > 0 for v in (*ohlc, adjusted)):
                candles[date] = [date, *(v * adjusted / ohlc[3] for v in ohlc), quotes["volume"][i] or 0]
        return {"currency": meta["currency"], "names": [meta[k] for k in ("longName", "shortName") if meta.get(k)],
                "candles": list(candles.values()),
                "prices": [{"date": d, "adjusted_close": c} for t, d, c in zip(stamps, days, closes)
                           if t >= recent and isinstance(c, (int, float)) and math.isfinite(c) and c > 0]}

    def sign_in(self):
        if self.crumb is None:
            try:
                self.session.get("https://fc.yahoo.com")
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
            self.crumb = self.session.get("https://query1.finance.yahoo.com/v1/test/getcrumb").strip()
            if not self.crumb or "<" in self.crumb:
                raise ValueError("Invalid Yahoo crumb")

    def company(self, symbol):
        """Sector, description and next earnings of a stock; category and description of an ETF (SPEC 6.9)."""
        self.sign_in()
        query = urlencode({"modules": "assetProfile,calendarEvents,fundProfile,price", "crumb": self.crumb})
        data = json.loads(self.session.get(
            f"https://query2.finance.yahoo.com/v10/finance/quoteSummary/{quote(symbol, safe='')}?{query}"
        ))["quoteSummary"]
        if data.get("error") or not data.get("result"):
            raise ValueError(f"Yahoo details unavailable: {symbol}")
        result = data["result"][0]
        profile, earnings = result.get("assetProfile") or {}, (result.get("calendarEvents") or {}).get("earnings") or {}
        when, eps = raw((earnings.get("earningsDate") or [None])[0]), raw(earnings.get("earningsAverage"))
        return {"name": plain((result.get("price") or {}).get("longName")), "sector": plain(profile.get("sector")), "industry": plain(profile.get("industry")),
                "category": plain((result.get("fundProfile") or {}).get("categoryName")), "description": plain(profile.get("longBusinessSummary"), 2000),
                "earnings_date": day(when) if when else None, "earnings_estimated": bool(when and earnings.get("isEarningsDateEstimate")),
                "eps_estimate": round(eps, 2) if isinstance(eps, (int, float)) and math.isfinite(eps) else None}

    def news(self, symbol, count=5):
        """The latest headlines Yahoo tags with this symbol: [{title, source, url, time (UTC)}]."""
        data = json.loads(self.session.get(
            "https://query1.finance.yahoo.com/v1/finance/search?" + urlencode({"q": symbol, "quotesCount": 0, "newsCount": 10})))
        return [{"title": plain(n["title"]), "source": plain(n.get("publisher")), "url": n["link"],
                 "time": datetime.fromtimestamp(n["providerPublishTime"], timezone.utc).isoformat(timespec="minutes")}
                for n in data.get("news") or []
                if symbol in (n.get("relatedTickers") or []) and plain(n.get("title")) and str(n.get("link")).startswith("https://")][:count]

    def profile(self, ticker):
        self.sign_in()
        query = urlencode({"modules": "summaryDetail,fundProfile,price,topHoldings", "crumb": self.crumb})
        data = json.loads(self.session.get(
            f"https://query2.finance.yahoo.com/v10/finance/quoteSummary/{quote(ticker, safe='')}?{query}"
        ))["quoteSummary"]
        if data.get("error") or not data.get("result"):
            raise ValueError(f"Yahoo profile unavailable: {ticker}")
        result = data["result"][0]
        assets = raw(result.get("summaryDetail", {}).get("totalAssets"))
        source = "Yahoo totalAssets"
        warnings = []
        if assets is None:
            source = "Yahoo netAssets"
            try:
                quote_data = json.loads(self.session.get(
                    "https://query1.finance.yahoo.com/v7/finance/quote?" + urlencode({"symbols": ticker, "crumb": self.crumb})
                ))["quoteResponse"]
                if quote_data.get("error"):
                    raise ValueError(str(quote_data["error"]))
                rows = quote_data.get("result") or []
                assets = raw(rows[0].get("netAssets")) if rows else None
            except (urllib.error.URLError, TimeoutError, ValueError) as error:
                if isinstance(error, urllib.error.HTTPError):
                    error.close()
                warnings.append(f"Yahoo netAssets fallback failed: {error}")
        fee = raw(result.get("fundProfile", {}).get("feesExpensesInvestment", {}).get("annualReportExpenseRatio"))
        for value in (assets, fee):
            if value is not None and (not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0):
                raise ValueError(f"Invalid Yahoo profile number: {ticker}")
        return {"net_assets": assets, "expense_ratio": fee, "assets_source": source, "warnings": warnings,
                "top10": top10(result.get("topHoldings") or {})}
