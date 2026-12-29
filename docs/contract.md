# Site data contract: `site/data/`

Written by `python -m pipeline`. Main file: `site/data/screen.json` (all themes). Read by `site/app.js`. Other files: price files (below), plus reserved holdings and history files that later tickets write.
Numbers are JSON numbers; `null` means "no value". Dates are ISO `YYYY-MM-DD`; timestamps are ISO 8601 UTC.
Fractions are fractions (0.0035 = 0.35%), money is USD.

## Top level

| Field | Type | Meaning |
|---|---|---|
| `data_source` | string | Adapter used (`yahoo`, `stub`). |
| `synthetic` | bool | `true` for stub data. The site must label it as not market data. |
| `generated_at` | timestamp | When the pipeline wrote the file. |
| `data_as_of` | date or `null` | Latest price date across all funds (for the SPEC 6.6 stale banner). `null` only if no fund has price data. |
| `weights` | `{size, cost, performance}` | Default score weights, `{"size": 0.4, "cost": 0.2, "performance": 0.4}` (SPEC 5.5). They are a copy of the numbers hard-coded in `pipeline/method.py`; a test checks they reproduce its scores. |
| `themes` | array of Theme | Themes with at least one eligible fund, in display order (SPEC 5.6, see below). |
| `no_eligible_themes` | array of NoEligibleTheme | Every other theme in `config/themes.yaml`, listed separately (SPEC 5.6), ordered by group then theme name. `themes` + `no_eligible_themes` = the whole taxonomy. |
| `funds` | array of Fund | Every classified fund (both theme lists), sorted by theme order (`themes` first, then `no_eligible_themes`), then rank (unranked last), then ticker. |
| `failed_fetches` | array of `{ticker: string, error: string}` | Funds whose fetch failed this run. They use last good data (`stale: true`), or, with none, are published with `status: "No price data"` (see "Fund with no data"). |
| `missing_issuer_links` | array of string | Tickers with no entry in `config/issuer_links.json`. |
| `benchmark` | string or `null` | Ticker from `config/settings.yaml` `benchmark` (QQQ) whose price file `prices/<TICKER>.json` was written this run, for the momentum chart (SPEC 6.8). `null` if unset or its fetch failed. Never classified, gated or scored. Optional: older files lack it. |
| `fear_greed` | object or `null` | Our own Fear & Greed gauge (SPEC 6.10, `pipeline/gauge.py`): `{as_of, score, label, week_ago, parts: {Momentum, Volatility, "Safe haven", "Junk bonds", Breadth, Strength}}`, each 0–100; Breadth and Strength are left out when too few funds have the history. `label` is one of Extreme fear, Fear, Neutral, Greed, Extreme greed. `sigma`: the signals' average standard deviations from their two-year average, without the 0–100 cap (negative = fearful). `backwardation`: VIX closed above VIX3M that day (`null` without a VIX3M close). Both optional: older files lack them. `null` when its prices fail. Optional: older files lack it. Display only. |
| `crisis_hedge` | object or `null` | Crisis context (SPEC 6.11, `pipeline/gauge.py`): `{as_of, returns: {SPY, IEF, GLD, DBMF}, all_down}`. `returns`: 3-month (91-day) price returns as fractions, on the last date all four have; `all_down`: SPY, IEF and GLD all under 0. `null` when a price fetch fails. Optional: older files lack it. Display only. |
| `benchmark_trend` | `{1m, 3m, 6m, 1y}` or `null` | The benchmark's `trend` (as on Fund), for the defensive-sectors comparison (SPEC 6.8). `null` when `benchmark` is. Optional: older files lack it. |
| `reference` | array of `{ticker, label, trend}` | Defensive sector funds from `config/settings.yaml` `reference`, for the momentum board only (SPEC 6.8). `trend` as on Fund. Each also gets a price file `prices/<TICKER>.json` (last 3 years) for the comparison chart. Never classified, gated or scored; a fund whose fetch fails is left out. Each also gets `holdings/<TICKER>.json` (matched apart from the funds'), an entry in `beating.json`, and, under its ticker instead of a theme name, `track.json` `now` and `stock-prices/<TICKER>.json`; never in `stocks.json` or `track.json` `months`. Optional: older files lack it. |

Theme order: groups in the fixed order Technology, Physical world, Social, Broad thematic (a pipeline choice; SPEC 5.6 does not order groups); inside a group, themes by `largest_net_assets` (descending), then name.

## Theme

| Field | Type | Meaning |
|---|---|---|
| `theme` | string | Theme name, as in `config/themes.yaml`. Join key to `Fund.theme`. |
| `group` | string | One of the four groups. |
| `window` | Window or `null` | Shared performance window (SPEC 5.3). `null` = performance unmeasured for the whole theme. |
| `candidates` | int | Classified funds in the theme (all gate statuses). |
| `eligible` | int | Funds with `status == "Eligible"`. Always ≥ 1. |
| `largest_net_assets` | number | Net assets of the largest eligible fund (our reading of SPEC 5.6 "largest fund"). |

Window: `{start: date, end: date, years: number (exact calendar days / 365.25), observations: int (aligned trading days)}`.

## NoEligibleTheme

| Field | Type | Meaning |
|---|---|---|
| `theme`, `group` | string | As in Theme. |
| `candidates` | array of `{ticker: string, name: string, status: string}` | Every classified fund in the theme, by ticker, with its failed gate as `status`. Empty when nothing in the directory matched the theme. Full fund records are also in `funds`. |

Example (live run 2026-10-17): `{"theme": "Hydrogen", "group": "Physical world", "candidates": [{"ticker": "HYDR", "name": "Global X Hydrogen ETF", "status": "Under $100M (established minimum)"}]}`

## Fund

Always present:

| Field | Type | Meaning |
|---|---|---|
| `ticker`, `name` | string | From the Nasdaq directory. |
| `theme`, `group` | string | Classification. |
| `first_trade_date` | date or `null` | Launch date from the data source. `null` only for a fund with no data. |
| `net_assets` | number or `null` | USD. |
| `assets_source` | string | `Yahoo totalAssets` (no marker), anything else gets the `*` fallback marker. |
| `assets_as_of` | date | Fetch date, or the override's as-of date. |
| `assets_stale` | bool | Assets from a failed fetch, or an override older than 45 days. |
| `expense_ratio` | number or `null` | Fraction. |
| `fetched_at` | timestamp or `null` | When this fund's data was last fetched successfully. `null` only for a fund with no data. |
| `stale` | bool | `true` = this run's fetch failed and last good data was reused. |
| `issuer_url` | string or `null` | Issuer fund page from `config/issuer_links.json`. Never Yahoo. `null` = show plain ticker. |
| `status` | string | `Eligible` or the first failed gate's text (SPEC 5.2). |
| `new` | bool | Age under 0.5 years (🆕). `false` when the age is unknown (a fund with no price data has no `age`). |
| `rank` | int or `null` | Rank within theme (1 = best). `null` unless eligible. |
| `score` | number or `null` | 0–100, within theme only. `null` unless eligible. |
| `cumulative_return`, `annualized_return`, `volatility`, `ratio` | number or `null` | SPEC 5.4, over the theme's window. `null` unless the fund is measured. |

Present when the fund has price data: `age` (years), `dollar_volume` (mean close × volume, last 63 days), `trend` `{1m, 3m, 6m, 1y}` (price return over the last 30, 91, 182, 365 days, measured from the last close on or before that day; `null` when the fund is younger than the period; display only, never scored). Optional in `trend` (older files lack them): `ytd` (since the previous year's last close on or before Dec 31), `1w` (last 7 days) and `1m_prev`, `3m_prev`, `6m_prev`, `1y_prev`, `ytd_prev` (that return as it was 7 days earlier; `ytd_prev` keeps the same Dec 31 start, so it is `null` in the year's first week).

Present only when `status == "Eligible"`: `percentiles` `{size, cost, performance}` (each 0–1; 0.5 = neutral for a missing fee or unmeasured performance) and `performance_unmeasured` (bool, the † flag). Score = 100 × (0.4 × size + 0.2 × cost + 0.4 × performance).

Fund with no data: a fund that failed to fetch and has no last-good data is still published, with `status: "No price data"`, `first_trade_date: null`, `fetched_at: null`, `net_assets: null`, `expense_ratio: null`, `assets_source: "Fetch failed"`, `assets_stale: true`, `assets_as_of` = today, `stale: false`, `new: false`, no `age`, and no price file. It is listed in `failed_fetches`.

Optional: `warnings` (array of string), non-fatal data-source problems.

Written by #9: `top_holdings`, array of up to 3 `{name: string, weight: number}` (weight is a fraction of the fund), largest first; derivation under "Holdings files". Absent = no holdings file; the Momentum overlap names it as having no holdings (never Yahoo's top 10, SPEC 4.1).

Optional: `partial_holdings`, array of up to 10 `{name, ticker, weight, company}`: Yahoo's top holdings, undated, only for an eligible fund without a holdings file. Used by the stock search and the fund's top 10 on the Momentum tab, marked as partial. Never used for overlap or for which stocks stocks.json lists and how they rank (only its `holders`).

## Score and rank

How `pipeline/method.py` computes them (the site shows them as written; the live-weight sliders were removed 2026-12-21):

- `score = 100 * (w.size * percentiles.size + w.cost * percentiles.cost + w.performance * percentiles.performance)`, computed in that order (floating point; ties depend on it).
- Rank inside a theme, eligible funds only, sorted by: `score` descending, then `net_assets` descending, then `ticker` ascending (string order). Rank 1 = first.

## Theme vs benchmark file (SPEC 6.8)

Path: `site/data/versus.json`, compact. `{"dates": {period: [date, ...]}, "gaps": {theme: {period: [number, ...]}}}`, periods `1m`, `3m`, `6m`, `ytd`, `1y`.

- `gaps`: the theme's return minus the benchmark's on each benchmark trading day after the period's start, both since that start, as a fraction. Theme return = median of its eligible funds, leaving out those younger than the period. Same length as `dates[period]`.
- Keys are themes in `themes`. A period is missing when no fund is old enough; both objects hold no periods when `benchmark` is `null`. Display only, never scored. The site hides the comparison when the file is missing.

## Price files (for charts, #6)

Path: `site/data/prices/<TICKER>.json`, one per fund that has at least one adjusted close, plus the benchmark and each reference fund.

`{"ticker": string, "dates": [date, ...], "adjusted_close": [number, ...]}`

- Same length, oldest first. Only days with an adjusted close (days where it is missing are left out).
- Coverage: the last 3 calendar years up to the fund's own last adjusted close (Feb 29 falls back to Feb 28), or back to the theme's `window.start` if that is earlier (a stale peer pulls the window end back). Younger funds have shorter files.
- Written atomically (temp file then rename), only when the run publishes (after the 90% check). Funds with stale data get their files rewritten from the last good data. Each run deletes the price files of tickers not in its `funds`.
- Theme charts rebase to the theme's `window.start` using these files.

## Holdings files (reserved, written by #9)

Path: `site/data/holdings/<TICKER>.json`, one per fund with a working issuer holdings source (SPEC 4.1). No file = "full holdings unavailable".

```json
{"ticker": "NATO", "as_of": "2026-10-16", "fetched_at": "2026-10-17T22:40:00+00:00", "stale": false,
 "source": "https://issuer.example/nato/holdings.csv",
 "holdings": [{"name": "Airbus SE", "ticker": "AIR", "isin": "NL0000235190", "asset_type": "Equity", "weight": 0.081}]}
```

- `as_of`: the issuer file's own date. `source`: the URL it came from (`config/holdings_sources.yaml`). `stale`: last good file reused after a failed fetch.
- Each holding: `name` (string), `ticker` (string or `null`), optional `isin`, `cusip`, `sedol` (only when the issuer gives them), optional `location` (issuer country as published, e.g. `"France"`; used in company matching), `asset_type` (string as published), `weight` (fraction of net assets, as published, not rescaled).
- Every published row is kept, including cash and derivatives. The overlap code drops non-equity rows (SPEC 4.1).
- `company` (added by #9): string or `null`. The pipeline's company key (SPEC 6.5 matching across all holdings files of the run). Rows with the same key are one company in every fund. `null` = non-equity row (`asset_type` is not `Equity`), left out of overlap and `top_holdings`. `site/overlap.js` sums by this key and does no matching of its own.
- Holdings failures never block publishing (SPEC 4.1): a fund whose fetch fails reuses its last good file (`stale: true`) or gets none; if the holdings step fails as a whole, `screen.json` is published with no `top_holdings`.
- Written for eligible funds with a source only. Parsers and fetch: `pipeline/sources/issuers/` (`PARSERS`, one module per issuer format). Matching and top 3: `pipeline/holdings.py`.
- `Fund.top_holdings` in `screen.json` = the 3 largest equity companies by weight, after summing rows of the same company with the SPEC 6.5 matching (identifier, normalized name with a compatible `location`, `config/holding_aliases.yaml` aliases; `never_merge` names match only their exact spelling). Each entry: `{name, weight}`. Absent when the fund has no holdings file.

## History snapshots (reserved, written by #8 / #7)

Path: `site/data/history/<YYYY-MM-DD>.json`, one per published run, named by the run's UTC date (`generated_at[:10]`). A rerun on the same day overwrites it. `site/data/history/index.json` lists the available dates, oldest first: `["2026-10-17", ...]` (a static site can't list a folder).

Snapshot shape (compact, no indentation): `{"date": "2026-10-17", "funds": {"MJ": ["Cannabis", 2, 60.0, 104143576], ...}}`

- One entry per fund in `screen.json`: `[theme, rank, score, net_assets]` (SPEC 6.4). `rank` and `score` are `null` unless eligible. Score rounded to 2 decimals, net assets to whole dollars.

## Help tab (#12)

The Help tab's Method steps take gate thresholds, window rules and weights from the SPEC 5 wording, not from this JSON. This file carries results, not rules (`weights` records the defaults used).

## How the site reads it

- Ticker links use `issuer_url` only (resolved by the pipeline from `config/issuer_links.json`; https only; an unparsable URL shows the plain ticker). They open in a new tab.
- Ranks and scores are shown as written (`rank`, `score`); Top 3 = `status == "Eligible"` and `rank <= 3`.

## Example fund

From the live Yahoo run on 2026-10-17 (abridged top level):

```json
{
  "data_source": "yahoo",
  "synthetic": false,
  "generated_at": "2026-10-17T22:48:31.365556+00:00",
  "data_as_of": "2026-10-16",
  "weights": {"size": 0.4, "cost": 0.2, "performance": 0.4},
  "themes": [
    {
      "theme": "Cannabis",
      "group": "Social",
      "window": {
        "start": "2023-10-16",
        "end": "2026-10-16",
        "years": 3.0006844626967832,
        "observations": 754
      },
      "candidates": 5,
      "eligible": 2,
      "largest_net_assets": 895766464
    },
    "..."
  ],
  "funds": [
    {
      "ticker": "MJ",
      "name": "Amplify Alternative Harvest ETF",
      "theme": "Cannabis",
      "group": "Social",
      "first_trade_date": "2015-12-03",
      "net_assets": 104143576,
      "expense_ratio": 0.0075,
      "assets_source": "Yahoo totalAssets",
      "warnings": [],
      "fetched_at": "2026-10-17T22:46:58.317313+00:00",
      "stale": false,
      "issuer_url": "https://amplifyetfs.com/mj",
      "assets_as_of": "2026-10-17",
      "assets_stale": false,
      "age": 10.869267624914443,
      "dollar_volume": 839708.5995598445,
      "status": "Eligible",
      "cumulative_return": -0.37102208493277034,
      "annualized_return": -0.14317175165784102,
      "volatility": 0.628886710666974,
      "ratio": -0.22765905087420013,
      "rank": 2,
      "score": 60.00000000000001,
      "new": false,
      "percentiles": {
        "size": 0.5,
        "cost": 1.0,
        "performance": 0.5
      },
      "performance_unmeasured": false
    },
    "..."
  ],
  "failed_fetches": [],
  "missing_issuer_links": [
    "..."
  ]
}
```

## Candle files (SPEC 6.9)

Path: `site/data/candles/<Yahoo symbol>.json`, compact, one per stock an eligible or defensive sector fund holds and per ETF on the site, plus SPY for the Momentum Score and the most liquid other US-listed ETFs (SPEC 6.9), written by `python -m pipeline.beating` (`stocks.yml`). Not in git: kept in the `candles` release and added by `pages.yml`. Display only.

`{"symbol": string, "name": string, "currency": string, "candles": [[date, open, high, low, close, volume], ...]}`

- Oldest first, up to 5 years, each date once, 6 significant digits, in `currency` (Yahoo's code; `GBp` is pence), adjusted for splits and dividends. `name` is the issuer's.
- `index.json`: `{"generated_at": string, "stocks": [{"company", "symbol", "name", "currency", "date", "last", "change", "etf"}]}`. `last`: the close on `date`; `change`: from the close before, as a fraction, `null` with one candle. `etf`: `true` for ETFs, the site's own and the others, whose `company` is `null`; left out for stocks. `company` is the holdings files' company key; two companies can share a symbol. Stocks without a price are left out.

Path: `site/data/info/<Yahoo symbol>.json`, written by `python -m pipeline.info` (last step of `stocks.yml`), kept in the same release as `info.tar.gz`. May be missing. Display only.

`{"symbol", "as_of", "name", "sector", "industry", "category", "description", "earnings_date", "earnings_estimated", "eps_estimate", "eps_currency", "quarters": [{"end", "eps", "estimate"}], "currency", "years": [{"year", "revenue", "profit"}]}`. Lists are oldest first and may be empty; other values may be `null`, except `symbol`, `as_of` and `earnings_estimated`. `currency` is for `years`; `category` is for ETFs. `earnings_date` is never in the past on `as_of`.

## beating.json (SPEC 6.8)

`site/data/beating.json`, compact, written by `python -m pipeline.beating` (`stocks.yml`), not by the refresh. Display only.

| Field | Type | Meaning |
|---|---|---|
| `generated_at` | string | When the job ran. |
| `stocks` | number | Companies looked up. |
| `unpriced` | array | `{name, tickers}` of those without a price. |
| `funds` | object | Ticker → `{as_of, pool, partial, periods, steady}`: last day measured, number of holdings looked at (up to 50), whether they are Yahoo's top 10, and per period (`1m`, `3m`, `6m`, `ytd`, `1y`; left out when the fund is younger) `{fund, priced, ahead, top}`: the fund's return, holdings with a return, how many beat the fund, and the best 10 as `{name, ticker, weight, return, gaps}`: `ticker` is the Yahoo symbol priced, `gaps` the stock's return minus the fund's in each of the five periods, in the order above (`null` when either is too young). `steady`: `{count, top}`, stocks ahead of the fund in 4 or 5 of the periods and the first 10 of them, five before four, then by `average` (mean of the known `gaps`), as `{name, ticker, weight, gaps, average}`. `pipeline.track` builds the "Leading 10" from the `6m` lists. |

## Stock price files (SPEC 6.8)

Path: `site/data/stock-prices/<theme name>.json`, compact, one per theme, written by `python -m pipeline.beating` next to `beating.json`. Display only: the 10-stock charts. Files of themes that are gone are deleted.

`{"dates": [date, ...], "stocks": [{"company": string, "ticker": string, "closes": [number, ...]}]}`

- `dates`: the funds' trading days over the last year, oldest first. `closes`: USD, dividend-adjusted, 5 significant digits; a stock that didn't trade on a day keeps its last close.
- `closes` ends on the last date, so a younger stock has fewer closes than there are dates.
- `company` is the holdings files' company key, `ticker` the Yahoo symbol priced (as in `beating.json`). Covers the 50 largest companies of each theme's top 5 funds and the 30 largest of its other eligible funds; those without a price are left out.

## track.json (SPEC 6.8)

`site/data/track.json`, compact, written by `python -m pipeline.track` (`stocks.yml`, after `pipeline.beating`). Display only. `months` is history: never rebuild it.

| Field | Type | Meaning |
|---|---|---|
| `generated_at`, `as_of` | string | When the step ran; last day measured in `beating.json`. |
| `now` | object | Theme → `{funds, periods}`: its top 5 funds, and per period (`1m`, `3m`, `6m`, `ytd`, `1y`) `{left, stocks}`: the funds without stock returns for it, and today's "Leading 10" as `{name, ticker, from, lead, held, gaps, average}`: `from` is the fund it was picked from, `lead` its return minus that fund's, `held` how many of the funds hold it, `gaps` its return minus that fund's in each of the five periods (`null` when either is too young), `average` its weight over the funds with full holdings (`null` without any). |
| `months` | array | Oldest first: `{date, start, end, closed, themes}`. `date`: day the picks were made; `start` / `end`: closes the returns run between (`null` before the first); `closed`: final. `themes`: theme → `{leading, common, funds}`, arrays of `{ticker, return}` (stocks also `name`), `return` `null` until known. |
