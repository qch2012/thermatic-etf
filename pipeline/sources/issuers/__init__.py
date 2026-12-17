"""Issuer holdings files (SPEC 4.1): one parser per issuer file format, all returning
{as_of: ISO date, holdings: [{name, ticker, asset_type, weight (fraction, as published), optional isin/cusip/sedol/location}]}.
Not Yahoo. `get` is the shared `pipeline.sources.http.Session().get` (throttle ≤3.3 req/s, retry with backoff on 429/5xx, User-Agent)."""
from datetime import date, timedelta
import re
import urllib.error
from urllib.parse import urljoin

from .advisorshares import parse_advisorshares
from .alps import parse_alps
from .ark import parse_ark
from .bitwise import parse_bitwise
from .corgi import parse_corgi
from .defiance import parse_defiance
from .etc import parse_etc
from .firsttrust import parse_firsttrust
from .flexshares import parse_flexshares
from .globalx import parse_globalx
from .harbor import parse_harbor
from .invesco import parse_invesco
from .ishares import parse_ishares
from .kraneshares import parse_kraneshares
from .mainmgt import parse_mainmgt
from .proshares import parse_proshares
from .roundhill import parse_roundhill
from .select import parse_select
from .sprott import parse_sprott
from .ssga import parse_ssga
from .strategas import parse_strategas
from .strive import parse_strive
from .tema import parse_tema
from .themes import parse_themes
from .vaneck import parse_vaneck
from .vistashares import parse_vistashares
from .wedbush import parse_wedbush

PARSERS = {"ishares": parse_ishares, "themes": parse_themes, "select": parse_select, "globalx": parse_globalx, "firsttrust": parse_firsttrust,
           "ark": parse_ark, "invesco": parse_invesco, "tema": parse_tema,
           "roundhill": parse_roundhill, "defiance": parse_defiance, "sprott": parse_sprott,
           "vaneck": parse_vaneck, "ssga": parse_ssga, "vistashares": parse_vistashares,
           "kraneshares": parse_kraneshares,
           "etc": parse_etc, "proshares": parse_proshares, "advisorshares": parse_advisorshares, "flexshares": parse_flexshares,
           "strive": parse_strive, "strategas": parse_strategas, "mainmgt": parse_mainmgt, "wedbush": parse_wedbush, "alps": parse_alps,
           "harbor": parse_harbor, "corgi": parse_corgi, "bitwise": parse_bitwise}
BINARY = {"vaneck", "ssga"}  # .xlsx files: parsers take bytes


def fetch(source, get, today=None, memo=None):
    """Download one fund's issuer file (`source` from config/holdings_sources.yaml) and parse it.
    A `{date}` (YYYYMMDD, Global X) `{mdy}` (MMDDYYYY, Tema) or `{m_d_y}` (MM_DD_YYYY, KraneShares) in the url, since those issuers name their files by day, is tried for today and the 6 days before; the first file that exists wins.
    A `link` (regex, one group) means `url` is a page that links to the file: Procure puts the day in the file name and deletes older ones."""
    def parse(text, **page):  # args: e.g. Roundhill's account (fund) inside a shared file
        parsed = PARSERS[source["parser"]](text, **source.get("args", {}), **page)
        for h in parsed["holdings"]:
            if h["asset_type"] == "Equity" and h["weight"] < 0:
                h["asset_type"] = "Other"  # a short or offsetting leg is not a position in the company
        return parsed
    raw = source["parser"] in BINARY
    memo = {} if memo is None else memo  # one download per URL per run (Roundhill's file holds every fund)
    get = lambda url, get=get: memo[url] if url in memo else memo.setdefault(url, get(url, raw=True) if raw else get(url))
    if "link" in source:
        page = get(source["url"])
        file = get(urljoin(source["url"], re.search(source["link"], page).group(1)))
        return parse(file, **({"page": page} if source["parser"] == "strive" else {}))  # Strive's file has no date; its page does
    if not any(p in source["url"] for p in ("{date}", "{mdy}", "{m_d_y}")):
        return parse(get(source["url"]))
    today, error = today or date.today(), None
    for back in range(7):
        day = today - timedelta(days=back)
        try:
            # A missing day is a 404, or on Roundhill's site a 200 HTML page that does not parse; either way try the day before.
            return parse(get(source["url"].format(date=day.strftime("%Y%m%d"), mdy=day.strftime("%m%d%Y"), m_d_y=day.strftime("%m_%d_%Y"))))
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            error = e
        except Exception as e:
            error = e
    raise ValueError(f"no file in the last 7 days ({error}): " + source["url"])
