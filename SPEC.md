# Thematic ETF Screener — Build Spec

Spec version 1.1 · 2026-10-07 (1.1: overlap uses full issuer holdings instead of Yahoo top 10)
Builder: Claude Code, working in this repo.

## 1. Goal

A website that shows the thematic ETF screen (currently on the Notion page "Thermatic ETF"). It must:

1. Refresh market data and scores automatically every US trading day.
2. Let an AI agent (Claude Code) re-screen on request: find new ETF launches, fix theme rules and update config.
3. Be interactive: sort/filter, live score weights, price charts, ranking history, and holdings overlap.
4. Be free to host. The site is public (GitHub Pages; user approved, 2026-10-28).

The website replaces the Notion page. The Notion page will only link to it.

## 2. Architecture

```
                 daily cron (GitHub Actions)
nasdaqtraded.txt ──┐
Yahoo Finance  ────┤
Issuer holdings ───┼──> pipeline/ (Python) ──> site/data/*.json ──> git commit
config/*.yaml  ────┘                                                   │
                                                                       v
                                       GitHub Pages (deploy after push / refresh)
                                                                       │
                                                                       v
                                                                      User 

Re-screen (on request): Claude Code edits config/ ──> runs pipeline ──> branch ──> User approves ──> merge
```

Two separate jobs. Keep them separate.

| Job | Changes | Runs | Who |
|---|---|---|---|
| **Refresh** | Prices, net assets, fees, holdings, scores, ranks | Daily, automatic | GitHub Actions. No AI. |
| **Re-screen** | Universe rules, themes, overrides, exclusions, issuer links, holdings sources, holding aliases | On request | Claude Code, edits `config/` only |

The refresh job re-applies the theme rules to the full Nasdaq directory each day. So new launches whose names match an existing rule enter automatically. Re-screen is for judgment calls the rules can't make.

## 3. Repo layout (suggested; builder may adjust)

```
config/
  themes.yaml          # taxonomy, exclusion regex, overrides, excluded tickers (seeded)
  issuer_links.json    # ticker -> official issuer fund page (seeded, 97 funds)
  aum_overrides.yaml   # manual net assets from issuer sites (seeded)
  holdings_sources.yaml # ticker -> issuer holdings file URL + parser name
  holding_aliases.yaml # company names that should match across funds (e.g. ADR vs local listing)
  settings.yaml        # gates, weights, windows, top-N, data source
pipeline/              # Python 3.12+: fetch, classify, gate, score, export, checks
  sources/             # data-source adapters (yahoo first; same interface for a paid API later)
    issuers/           # one holdings parser per issuer file format (iShares, Global X, ARK, ...)
tests/
site/
  index.html, app.js, style.css
  vendor/              # charting lib copied locally (no CDN)
  data/                # generated JSON (committed by the daily job)
reports/               # re-screen reports
seed/                  # 2026-10-06 baseline from the Notion version (read-only reference)
.github/workflows/     # refresh.yml
CLAUDE.md              # standing rules for the agent
.claude/commands/rescreen.md
CHANGELOG.md
```

## 4. Data sources

| Data | Source | Notes |
|---|---|---|
| Universe | `https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt` | Keep rows with `ETF = Y` and `Test Issue = N`. Covers all US exchanges. |
| Daily prices (adjusted close, close, volume), first trade date | Yahoo chart endpoint, 5-year daily range | Adjusted close = total return including distributions. |
| Net assets, expense ratio, category, top 10 holdings | Yahoo quoteSummary (`summaryDetail`, `fundProfile`, `topHoldings`, `price`) | Needs cookie + crumb session. Top 10 is used only for funds without issuer holdings, in the top-3 holdings column and the stock search, never for overlap. |
| Full holdings (every position, weight, identifiers, as-of date) | Issuer holdings file or page, URL in `config/holdings_sources.yaml` | Used for overlap and the top-3 holdings column. Fetched for eligible funds. See 4.1. |
| Prices of single stocks (candles, adjusted close, currency, company name) and exchange rates | Yahoo chart endpoint, 5-year daily range (2 years kept for 6.8) | For the "Leading 10" tab (6.8): the top 50 holdings of each theme's top 5 funds by score. For the Charts tab (6.9): every stock an eligible fund holds, the site's own ETFs, and the most liquid other US-listed ETFs (volumes from Yahoo's quote endpoint, 200 per request). Fetched by their own job (7). |
| Company details: sector, description, earnings | Yahoo quoteSummary endpoint | For the box on the Charts tab (6.9), every symbol with a chart. Last step of the same job (7). |
| Net-asset fallback | Yahoo quote `netAssets`, then `config/aum_overrides.yaml` | Mark the source on the site (`*`). |
| Fund page links | `config/issuer_links.json` | Ticker links go to issuer pages, never Yahoo. Missing link → show plain ticker and list it in the re-screen report. |

Requirements:
- **Yahoo is unofficial and can break or block cloud IPs.** Put all Yahoo calls behind one adapter with a fixed interface (history, profile). A paid provider (EODHD, FMP, Tiingo) must be addable as a second adapter selected in `settings.yaml`, with no changes elsewhere.
- Throttle (about 3–4 requests/second max), retry with backoff on 429/5xx, and reuse one HTTP session.
- Fetch only what's needed: full profile + 5-year prices for funds that pass name classification (roughly 350–450), not all 5,758 ETFs.
- Per-fund failure: reuse that fund's last good data and mark it stale. Never silently drop a fund.

### 4.1 Issuer holdings

Why: Yahoo lists only each fund's top 10 holdings, and gives the same company different symbols in different funds (e.g. Airbus is `AIR.PA` in NATO but `EADSY` in EUAD). Both make overlap come out too low. The issuer's own holdings file lists every position.

- Source: the daily holdings file (CSV/XLSX/JSON) or holdings table published on the issuer's fund page. Record the URL and parser per ticker in `config/holdings_sources.yaml`.
- One parser per issuer file format, in `pipeline/sources/issuers/`, all returning the same shape: as-of date and a list of rows (name, ticker, ISIN/CUSIP/SEDOL if given, asset type, weight as % of net assets).
- Keep the issuer's weights as published. Drop cash, currency, futures, swaps and other non-equity rows from overlap; don't rescale the remaining weights.
- Same rules as Yahoo: throttle, retry with backoff, reuse last good data and mark it stale with its as-of date.
- A fund with no source or a failed parse gets no overlap numbers. Show "full holdings unavailable" and list it in the re-screen report. Don't fill in with Yahoo's top 10: mixing full and partial lists makes numbers incomparable. Three places do use Yahoo's top 10 for such a fund, marked as partial: the stock search (6.9), the top-3 holdings column and the fund's own top 10 on the Momentum tab (6.8). Why: a fund's largest positions are what decides those, so a partial list is still useful there.
- Holdings failures don't block publishing (they don't affect scores).

## 5. Screening method (must match exactly)

This is the method user approved on the Notion page. Do not change it without his approval.
### 5.1 Universe and classification
1. Start from the Nasdaq directory (ETFs only, no test issues).
2. Drop any fund whose name matches `exclude_name_regex` (leveraged/inverse, option-income, buffer, bond, spot crypto, futures, etc.) or whose ticker is in `exclude_tickers`.
3. Classify by fund name, case-insensitive. Rules are ordered; **first match wins**. `overrides` (ticker → theme) beat the rules.
4. Each theme belongs to one of four groups: Technology, Physical world, Social, Broad thematic (Morningstar's framework).

### 5.2 Gates (pass/fail, in this order; record the first failure as the fund's status)
| Gate | Rule | Status text |
|---|---|---|
| Price data | Has price history | `No price data` |
| Net assets | Has a net-asset value from any source | `No net-asset data` |
| Size | Age ≥ 3 years: net assets ≥ \$70M. Age < 3 years: ≥ \$25M | `Under $70M (established minimum)` / `Under $25M (emerging minimum)` |
| Liquidity | Mean of (close × volume) over the last 63 trading days ≥ \$0.5M | `Under $0.5M avg daily $ volume` |

Age = (last price date − first trade date) / 365.25 days.

### 5.3 Shared performance window (per theme)
- **Measured funds** = eligible funds aged ≥ 0.5 years. Funds under 0.5 years are flagged 🆕 and don't affect the window.
- Window end = the latest trading date common to all measured funds in the theme.
- Window start = the later of (a) the latest first-trade date among measured funds and (b) end − 3 years; then moved forward to the first common trading date on or after it.
- All measured funds use the **same aligned daily observations** (intersection of their trading dates). No prices before the start date.
- L = exact calendar days from start to end / 365.25.
- If L < 0.5 years, or the theme has no measured funds, performance is unmeasured for the whole theme.

### 5.4 Metrics
- Cumulative total return = P_end / P_start − 1 (adjusted close). This is what the return column shows.
- Annualized return = (P_end / P_start)^(1/L) − 1, for every measured window including those under 1 year.
- Annualized volatility = sample std (ddof=1) of daily log returns on the aligned dates × √252.
- Ratio = annualized return / annualized volatility. Higher is better. Not Sharpe (no risk-free rate subtracted).

### 5.5 Score (0–100, within theme only)
Percentiles are computed among eligible funds in the same theme, using average ranks for ties: percentile = rank / n, so the best fund gets 1.0 and a sole fund gets 1.0.

| Part | Weight | Input | Missing value |
|---|---|---|---|
| Size | 40% | Net assets (higher better) | n/a (gated) |
| Cost | 20% | Expense ratio (lower better) | Neutral 0.5 |
| Performance | 40% | Ratio, percentile **among measured funds only** | Neutral 0.5, flagged † |

Score = 100 × (0.4 × size + 0.2 × cost + 0.4 × perf). Rank by score within theme; break ties by net assets. Scores aren't comparable across themes; the UI must say so.

### 5.6 Display defaults
- Top 3 per theme, **no minimum score**.
- Themes grouped by the four groups, ordered by the largest fund's net assets.
- Themes with no eligible fund are listed separately with their candidates and failure reasons.
- Dollar volume is shown but not scored (it rises with size and would count size twice).

## 6. Website features

All views read static JSON. No server code.

1. **Main screen.** Removed 2026-12-21 with the Funds tab. `screen.json` still carries every fund's gate status, rank and score; Momentum reads them.
2. **Live weights.** Removed 2026-12-21 with the Funds tab. Ranks shown are the pipeline's, at the default weights.
3. **Price charts.** Per-ticker price files, loaded lazily, feed the Momentum charts (6.8). The Funds tab's own fund and theme charts were removed 2026-12-21.
4. **Ranking history.** Each daily run saves a compact snapshot (ticker → theme, rank, score, net assets). Not shown on the site since the Funds tab was removed (2026-12-21); kept for later use.
5. **Overlap.** Using full issuer holdings (4.1): overlap(A, B) = Σ min(weight_A, weight_B) over shared companies. Shown in the Momentum panel for the ticked funds (6.8); the Overlap tab was removed 2026-12-21. Highlight pairs ≥ 30%; flag pairs whose holdings dates differ by more than 7 days.
   - **Shared company:** match at company level, so ADRs, GDRs, local listings and share classes of one company count as one holding (sum their weights within a fund first). Why: overlap measures exposure to the same business, and issuers hold different listings of it. Match on identifier (ISIN, else CUSIP/SEDOL) when both rows have one, then on normalized company name (lowercase; drop ADR/GDR, class, "ordinary shares" and legal suffixes like Inc/Corp/PLC/AG/SE/SA/Ltd), then on the same US-style ticker plus the same first word of the name (issuers abbreviate names differently; the word keeps apart companies that share a symbol on two exchanges, like AAR and Airbus, both `AIR`), then on `config/holding_aliases.yaml`.
   - Load per-fund holdings files lazily (`site/data/holdings/<TICKER>.json`).
6. **Status bar.** In the top bar, next to the title: data as-of date and fund count, plus the number of failed fetches when any (last run time and failed tickers in its tooltip). A stale banner if data is older than 2 trading days. A "Help" tab: how to read the Momentum board, then section 5 in five one-line steps, each with its reason. The full rules and reasons are in the appendix, not on the page.
7. Responsive down to 390 px wide, and as wide as the window on large screens. On a normal screen the Charts tab is exactly as tall as the window, with the candles taking the space left. Keyboard-accessible controls. No external CDNs, fonts or trackers. Add `noindex`.
8. **Momentum board.** Each theme's return per period = median of its eligible funds' 1M / 3M / 6M / YTD / 1Y price return (last close vs the last close on or before 30 / 91 / 182 days earlier, the previous Dec 31, or 365 days earlier), and its trailing realized volatility (`rv63`, `rv126`, `rv252`: annualized sample standard deviation of daily log returns over 63 / 126 / 252 trading days) = median of its eligible funds'. Each theme has a direction by 1M vs 3M: Flat (1M moved less than 0.25σ using `rv63` scaled to 30 days, or less than 2% when `rv63` is absent), else Rising (both up), Recovering (1M up, 3M down), Fading (1M down, 3M up), Falling (both down); a 3M of zero counts as up; themes with no 1M or 3M are too new. Why 3M: it includes the last month, so it shows whether last month's gain has made up for an earlier fall (Rising) or not yet (Recovering). Tested 2026-12-23 on 34 themes over about two years of daily prices (today's funds only, so it describes the labels and predicts nothing): against the 2 months before instead of 3M, 23% of Recovering labels were on themes within 3% of their one-year high, with 3M 2%; the 3M sign matched the trend seen in hindsight (3 months either side) on 76% of days, against 64 to 75% for the 2 months before, the 5 months before, 6M, 100 / 126 / 200-day average prices and being within 10% of the high. Why Flat at ±0.25σ: volatility spans ~13% to ~110% across themes, so a fixed ±2% flagged low-volatility themes Flat 30% of the time vs 10% for high-volatility themes; tested 2026-12-29 on 37 themes over ~2.5 years, ±0.25σ balanced both at ~21% and cut direct up↔down flips from 2.0 to 1.5 a year per theme at the same sign accuracy (72%). The direction is the same whichever period is chosen, because it describes now. A grid (rows 1M up / down / flat, columns 3M up / down) counts the themes in each direction; clicking a cell lists only those themes, clicking it again lists all; each tile has a dot in its direction's colour. Next to each 1M number, the tile shows a green ▲ / red ▼ for better / worse than the 1M return 7 days earlier (stronger colour for a bigger change, full at 10 points); hovering over it shows that week-ago return and the last 7 days' return (1W), each the median of the theme's eligible funds; 1W is there because the 1M return also improves when an old bad week leaves the window. One list (Leaders; the Buckets view was merged into it 2026-12-21) ranks every theme by one period's return, best first, or by a Sort switch: `Best` (raw return), `Risk-adj (σ)` (period return divided by its matched realized volatility scaled to the period's length: `rv63` for 1M/3M, `rv126` for 6M, `rv252` for 1Y, and elapsed-days matched for YTD; tiles show the full-list σ rank and shade by σ with raw % alongside; tested 2026-12-29 across all 21 monthly rebalance cohorts on 1M/3M/6M, vol-adjusting lifted Ret/Vol by +27% to +54% and cut max drawdown by 3 to 5 points), or `Most improved` (how much that return improved in a week; tiles show the active sort's full-list rank) (1M / 3M / 6M / YTD / 1Y buttons, 1M by default, the same setting as the chart's period buttons below, so picking a period in either place changes both; tiles show and are coloured by that period's return; each tile has the same arrow on its first line for that period (its return now vs. 7 days earlier, `<period>_prev`), with the week-ago and 1W numbers in its tooltip, to keep the list short; themes without a return for it are left out), headed by how many of the listed themes are up over that period (zero counts as up), so a broad rise vs. a few leaders shows at a glance. A second row of buttons filters the list by how each theme did against the benchmark (QQQ) over the whole period, with counts: Beating (ahead on most days and at the end), Late jump (ahead only at the end), Faded (ahead on most days, not at the end), Lagging (neither). The page opens on Beating, with 1M and Best, because the themes ahead of the benchmark are the ones to look at first; All shows the rest. Each day compares the median return of the theme's eligible funds since the period's start with the benchmark's; ahead means by more than 1 point, most means over half the days. Ranks stay those of the full list. A theme whose funds disagree (at least a third ended ahead of the benchmark by more than 1 point and at least a third did not) gets a ◐ mark with the count ahead, e.g. ◐ 1/2, and keeps its group; the side panel's result line shows one dot per eligible fund, best first: green ended ahead, hollow level (within 1 point), red behind, with the fund's end gap and own group in its tooltip, worked out the same way from its price file. Under the list, a chart draws the daily gap to the benchmark (dashed line at zero) for every theme shown, with a `Lines` / `Risk / Return` toggle (when realized volatility is present) that switches to a scatter of period return (%) vs period 1σ volatility (%) with QQQ as a horizontal dashed line (and diamond marker) and diagonal iso-σ rays (`-1σ` to `+2σ`), so raw return vs QQQ and risk-adjusted σ read together; in both views the first five coloured and named in a legend and, shortened, at the line ends or dots, with the same colour on their tiles, the rest grey; hovering over a tile, line or dot highlights both, clicking opens its theme. The theme's side panel has one chart, "Performance vs QQQ, in points": the theme's daily gap (its median fund), drawn thick and labelled with its short name, shaded green above / red below, behind the thinner fund lines, with the benchmark as a dashed line at zero. A theme with one fund shows that fund as the theme line. When no fund covers the period, the median is taken from the chart's later start and no group is shown. Above the chart: the group name, a bar for the share of days ahead and the end gap with ▲ / ▼ / ≈ (level, within 1 point), explained in tooltips. Clicking a theme opens a side panel with its eligible funds (by rank; top 3 by score highlighted) and their five returns, green for gains, red for losses, darker for bigger moves, empty when the fund is younger than the period. Each 1M return there has the same arrow as the tiles, with the week-ago and 1W numbers in its tooltip. Each fund has a tick box: up to 5 ticked (the chart has 5 line colours), the top 3 by current score at first, so the live weights apply; clicking a fund's ticker ticks it too. The ticked funds drive everything below. A chart of them over the chosen period (1M by default), each as its gap to the benchmark in points, both rebased to 100 at their last close on or before the period's start, so the benchmark is flat at zero. A compare table, one column per ticked fund: launch date, net assets, expense ratio, average daily $ volume (63 days), number of holdings, score; the best value in each row is bold when 2+ funds have one. Holdings counts companies in the full holdings file, each once (6.5 matching), without cash, swaps or positions worth nothing; it is never bold, since more isn't better, and shows — without a full file. An overlap list with one row per pair of ticked funds with full holdings, highest first, with the number of shared stocks (6.5 formula; 30%+ highlighted; ⚠ when the holdings dates are over 7 days apart; funds without full holdings named); clicking a pair lists the shared companies with both weights and the counted (smaller) one. The top 10 common holdings of the ticked funds: stocks in 2+ of them with full holdings, by average weight (a fund without the stock counts as 0%; with one such fund, that fund's own top 10). Clicking a ticker shows that fund's own top 10 holdings instead, each next to the ticked funds' average weight (a fund without full holdings shows Yahoo's top 10, marked as such, and stays out of the average). Next to the top 10, in tabs so the panel doesn't get longer, is "Leading 10": the same two tabs for a theme, a clicked ticker and a defensive sector. A tick box inside "Leading 10", "Only stocks ahead in all time frames", filters it (below); it is a filter and not a third tab, because the two lists overlap a lot. In every stock list five dots after the ticker show 1M / 3M / 6M / YTD / 1Y, green where the stock was ahead of the fund it is compared with, and the row is green when it was ahead in all five, yellow in four, because a steady lead says more than one good month and the two should tell apart at a glance; a period the stock or fund is too young for counts as not ahead. Without a clicked ticker, "Leading 10" goes through the theme's top 5 funds by score in turn and takes from each the stock furthest ahead of that fund itself over the chosen period (1M / 3M / 6M / YTD / 1Y, the page's shared setting; every period has its own list), skipping stocks already picked, until there are 10; it shows the fund each came from, the gap in points, the average weight over those of the 5 with full holdings, and how many of the 5 hold it (⚠ when only one does, because it may not represent the theme); with one fund in the theme the source fund and held-by columns are left out, as they would say the same on every row. Why in turn: one fund can't fill the list. Only a fund's 30 largest companies count (a fund without full holdings: Yahoo's top 10), because with 50 the same rule did worse than holding everything in Aerospace & defense (35% against 45% a year, 2023 to 2026). It ignores the ticked funds. Only the 6-month list was tested, so the track record below always saves that one; the other periods show what leads now and have no track record. It is a list to study, not a proven way to beat the funds: the backtest used today's holdings for past years, which flatters it. Under the common holdings and "Leading 10" sits their track record (`pipeline/track.py`, `track.json`). On the first run of each month, both lists are saved for every theme and never edited, because a backtest on today's holdings is flattered by hindsight and a saved list can't be; the saved common holdings are those of the top 5 funds, whatever is ticked. A month runs from the first close after its picks (made with that day's close, so nobody could buy at it) to the first close after the next picks. Shown for equal amounts, in USD with dividends, before trading costs: the latest month, all months compounded, how many of the 5 funds it beat in the latest month, and months ahead of the typical (median) fund. A stock that stops trading keeps its last price; a price that can't be fetched keeps the last known return. No backtest returns are shown. A chart button next to the tabs, on every tab, shows or hides a chart of the listed stocks: each one's return in % over the chosen period (1M / 3M / 6M / YTD / 1Y, the page's shared setting), in USD with dividends, best first in the legend; clicking a stock in the legend hides or shows its line, and "Hide all" / "Show all" switches all of them, so a few can be compared alone (the choice holds across periods); stocks 6 to 10 reuse the five line colours dashed, because only five all tell apart. A stock too new for the period or without a price is named below the chart instead of drawn. Prices cover the 50 largest companies of each theme's top 5 funds and the 30 largest of its other eligible funds (`stock-prices/`), because a shared top 10 rarely goes deeper. With that box ticked, "Leading 10" lists up to 10 stocks that were ahead of their fund in all five periods, then in four, each group by average gap in points, whatever period is chosen. Ticking it also opens the chart, with the all-five stocks only; unticking goes back to the period's list. With a clicked ticker or a defensive sector they are compared with that fund; for a theme, with its top 5 funds by score, and a stock several of them hold counts once, against the fund where it was ahead in the most periods (the better-ranked fund on a tie). Why: a list per period shows who leads now; this one shows whose lead holds. Dots come before the gap, so one huge period can't outrank a steady lead. With a clicked ticker or a defensive sector, "Leading 10" is that fund's own list: up to 10 of its holdings whose return over the chosen period is above the fund's, biggest gap first, with weight, return and the gap in points (the fund's return is in the caption). Why: it shows which holdings did better than owning the whole fund. It looks at the fund's 50 largest companies (a sector fund's 30, Yahoo's top 10 for a fund without full holdings), because small positions barely move the fund, and only at each theme's top 5 funds by score, to limit calls to Yahoo. Returns include dividends and are in USD, each day's price converted at that day's exchange rate, because the fund's own return is; stock and fund are measured to the same day. Issuers write foreign tickers in several ways, so a Yahoo symbol is accepted only when Yahoo's company name matches the issuer's; the rest stay unpriced, are left out of the count in the caption and listed in the re-screen report, and can be set in `config/stock_symbols.yaml`. A price that changes 5x or more in a day is treated as an error in Yahoo's history, and only the prices after it are used. Chart: each line labelled with its symbol at its end, end values in the legend; a fund younger than the period is left out and named below the chart; when no fund in the theme is old enough, the chart starts instead at the first date the charted funds share, i.e. the youngest one's first close, and says so), with the `benchmark` fund in `config/settings.yaml` (QQQ) as a dashed line; 1M / 3M / 6M / YTD / 1Y buttons redraw it over that period (30 / 91 / 182 days, the year so far from the previous year's last close, or 365 days; rebased at its start the same way) and re-rank the Leaders list to match, and the choice carries over to the next chart opened; its price file is published but it is never classified, gated or scored. A "Defensive sectors" row shows the reference funds in `config/settings.yaml` (XLU, XLP, XLV, XLRE) with their own 1M return and direction, for comparison, their own direction grid (same rule; a click filters the sector tiles and the chart below, like the themes' grid; each sector keeps its line colour), and a chart of the listed sectors' gaps to the benchmark (QQQ, dashed at zero) over the list's chosen period; they are never classified, gated or scored. Clicking one shows their five returns next to the benchmark's (QQQ), and a chart over the chosen period with the benchmark as a dashed line at zero, drawn as gaps to it in the same way; their price files are published for that. Under it, the clicked sector fund's top 10 holdings by weight and its own "Leading 10", with the same filter (among its 30 largest companies), with the same chart, because a sector can rise on a few names only; clicking another ticker switches to that fund. Holdings come from State Street's daily files, are matched apart from the screened funds', and never reach overlap, the stock search or the track record. Display only: never scored.
9. **Charts tab and stock search.** Replaced the Stocks tab and its cross-theme ranking on 2026-12-24, because the long pre-filled list was seldom used. A search box on the Momentum and Charts tabs (symbol or name) covers every equity holding of the eligible funds, at any weight, the defensive sector funds' stocks that have a chart, the site's own ETFs (all screened funds, the sector funds and the benchmark), and the most liquid other US-listed ETFs, about 600: those that trade at least \$20M a day (Yahoo's 3-month average volume × price, from the Nasdaq directory), because those are the widely used ones. Leveraged and inverse ETFs are left out by name, because they reset daily, so a long-term chart misleads. `chart_etfs` in `config/settings.yaml` (KMLM, CTA) are charted whatever they trade, to compare trend funds with DBMF. These are for charts only: never classified, gated or scored. If the directory or the volumes can't be read, that night has only the site's own ETFs. It lists up to 6 stocks and 6 ETFs, an exact symbol first; Enter opens the first. Picking one, or clicking a stock name in any stock list on the Momentum tab, opens it on the Charts tab at `#charts/<Yahoo symbol>`, so Back and reload work.
   - **Chart:** daily or weekly candles for up to 5 years, with 1M / 3M / 6M / YTD / 1Y / 5Y buttons (1Y by default), a log price scale (on by default), and three styles: candles (default), a line of closes, and Heikin Ashi, whose averaged prices are only drawn: values, indicators and the last-price line use the real ones. Drawn with a copy of TradingView Lightweight Charts in `site/vendor/` (Apache 2.0; its logo on the chart is the attribution the license asks for), loaded only when a chart is opened.
   - **Prices** are in the stock's own currency, adjusted for splits and dividends (each candle scaled by adjusted close over close), so a payout doesn't look like a loss; older prices are therefore lower than those paid at the time. Returns can differ from "Leading 10" for foreign stocks, which it converts to USD. As in 6.8, a Yahoo symbol is accepted only when the company names match, and after a 5x change in a day only later candles are kept. A stock without a price says so and still shows its ETFs; the page first asks for a fresh list of charts, as a tab can stay open over the nightly update. ETFs are priced by their own ticker.
   - **Beside the chart:** a menu of the user's own named watchlists (create, rename, delete, add the open chart), saved in the browser only (no accounts, no server). It lists each stock's last close and its change from the close before, biggest gain first; the headings sort. Below it, as on the user's own trading page, a box about the open stock: sector and industry (an ETF: its category), the first sentence of its description (no scrolling), and its earnings: next date, EPS of the last 4 quarters against the estimates and the next estimate, and revenue and net profit of the last 4 financial years with their growth. All from Yahoo and dated. No news, by the user's choice (2026-12-24). Then the 3 eligible ETFs with the largest weight in the stock, Broad thematic included, each with a link that opens the fund on the Momentum tab. "Show all" lists every such ETF with its 1M and 3M return and its direction (6.8 rule), which also colours the bar. For an ETF: its theme, returns, direction or gate status, and issuer page. Weights from Yahoo's top 10 (funds without full holdings) are marked *.
   - **Indicators:** a menu adds them; as on TradingView, its name and values at the cursor are in the top left of its panel, with buttons to hide, set up (with an explanation) and remove it. Tables (Momentum Score, support / resistance) float on the chart and can be moved and hidden. Signals are symbols, not words, and are explained at the name when the cursor is on their candle. Volume and the 50 / 200-day averages (10 / 40 weeks on weekly candles) start on. The rest are those of the user's own trading page: EMA, Bollinger Bands, log regression channel, RSI, MACD, Momentum Score (0 to 100 from 13 checks; relative strength against SPY, whose candles the nightly job also fetches), Volume Divergence, support / resistance zones and Market Memory Average. Compared with that page's Python on two stocks on 2026-12-24: same values, except that Bollinger uses the population deviation, as TradingView does. Volume Divergence (cyatophilum, MPL 2.0), the zones (BigBeluga) and Market Memory Average (Zeiierman, both CC BY-NC-SA 4.0, so non-commercial only) are adapted from published scripts and sit in `site/vendor/` under those licences.
   - **Drawings:** horizontal line, trend line, Fibonacci retracement and a measure line (% change, price difference and candle count from the first point to the second, with a dashed line and a price tag on the axis at each end) and a date and price range (a shaded box with the price change, %, candle count, days and both dates) and a one-line text note (double-click to edit, colour of your choice); select, move and delete. Saved per symbol in the browser as dates and prices, so they hold on weekly candles. Prices are not moved when a later dividend shifts the adjusted candles.
   - **TradingView scripts:** the user can paste them (Pine v5 or v6) through the same menu, kept in the browser. They run with Resin (`site/vendor/`, Apache 2.0), an independent engine, because TradingView's can't be used outside its site. Each runs in a worker (`pine-worker.js`) and is stopped after 10 seconds, so it can't freeze or touch the page. Drawn: plots, levels, shapes, characters, arrows, fills, background and candle colours, lines, boxes, labels. Not drawn: tables, a script's own candles, points shifted past the last candle. Resin ends any loop after 10,000 rounds. Checked against published formulas on 2026-12-24: 25 of 27 common `ta.*` functions agreed; `ta.supertrend` (direction reversed) and `ta.kc` / `ta.kcw` (band width) are corrected in `pine-worker.js`.
   - Display only: never scored.
9a. **Performance tab (6.10).** A box takes up to 10 symbols separated by commas; the chart shows each as a line in % since the left edge of the view (1M / 3M / 6M / YTD / 1Y / 5Y), with a legend sorted best first (click to hide). As on StockCharts' PerfChart, a drag bar under the chart resizes or slides the window over the shared history (chart drag and zoom move it too), and a Histogram button shows each symbol's change over the window as bars. All start on the same day (the youngest symbol's first close if later), so none gets a longer stretch. Each in its own currency. The list is in the address (`#perf/AAPL,MSFT`) and remembered in the browser. Any symbol with a chart (6.9). Display only: never scored.
10. **Fear & Greed gauge.** Our own market-mood score, 0–100, in the top bar next to the data line (`pipeline/gauge.py`, from Yahoo daily prices of SPY, ^VIX, ^VIX3M, TLT, HYG, LQD and the screened funds' price files). Six signals, higher = greedier: Momentum (SPY vs its 125-day average), Volatility (VIX vs its 50-day average, inverted), Safe haven (SPY minus TLT 20-day return), Junk bonds (HYG minus LQD 20-day return), Breadth (share of screened funds above their 50-day average), Strength (screened funds at a 52-week high minus those at a 52-week low, as a share of funds; a fund counts once it has 252 closes, a day needs 20 funds; either is left out when it lacks a year of readings). Why the last two: they measure how wide a move is, so a fast bounce in a weak market doesn't read as greed; they lean to technology, like the screen. Each is placed against its own last 504 trading days: 50 + 50 × (standard deviations from their average) / 3, kept to 0–100; the score is their average, rounded. Why not a rank: a rank put any scare at the bottom of its year near 0, so a mild scare after a calm year read like a crash (November 2026 and April 2025 both scored about 0); on this scale they score 11 and 3, and the score moves about half as much week to week. Breadth and Strength use each fund's full Yahoo history, not the 3-year chart files, so they have two years to compare with. Labels: under 25 Extreme fear, under 45 Fear, under 56 Neutral, under 76 Greed, else Extreme greed. The top bar shows it in red only under 25, as "● Extreme fear · <depth>σ" in solid red, with a small bar; at any other reading it shows a grey outlined "○ No signal · <label> <score>" with an empty bar, so the place where the signal appears is always visible. Depth is the signals' average σ without the cap (`sigma`), because a capped score sits at 0 through a crash and reads as a floor it isn't (COVID went to 5.8σ, about −47 on the 0–100 scale). The bar runs from 1.5σ (where Extreme fear starts) to 6σ, with a tick at 4σ (in all 7 scares since 2010 that passed it, QQQ's low came within 9 trading days of the peak) and a mark at COVID's 5.8σ. Why depth: deeper Extreme fear was followed by larger 3-month QQQ gains (score 0–8: +19%, 17–24: +8%). When VIX also closes above VIX3M (backwardation, `backwardation`), it shows "●●" in a darker red, because on those days QQQ rose 13% on average over 3 months, against 8% after Extreme fear alone; backwardation alone did little better than an average day, so it is never shown on its own. A "fear easing" state after the score leaves Extreme fear was tested and left out: on the day it is known, exits did no better than an average day (`docs/fear-greed-backtest.md`, follow-up). Why: a backtest against QQQ (`docs/fear-greed-backtest.md`, 2026-12-21) found that only Extreme fear had an edge (QQQ +12% on average over the next 3 months, 5 scares since 2021, against +4% on an average day); Fear, Neutral and Greed did no better than an average day and Extreme greed was too rare to judge. Its tooltip is short: the depth against the 1.5σ start, 4σ tick and COVID's 5.8σ, the backtest's 3-month result, and the date (the grey chip's says only Extreme fear has had an edge); the per-signal scores stay in `screen.json` only, which says it is not CNN's index. Why our own: CNN has no official feed, and ours never goes missing; it follows CNN's idea with the parts Yahoo has. Written to `screen.json` as `fear_greed`; a failure leaves it `null` and never blocks publishing. Display only: never scored.

## 7. Daily refresh job (GitHub Actions)

- Schedule: weekdays 17:00 UTC (mid-session: 12:00 EST / 13:00 EDT; today's price is the latest trade) and 22:30 UTC (after the US close in both EST and EDT), plus manual `workflow_dispatch`. Both runs share a UTC date, so the evening run replaces the midday history snapshot and rank history stays on closing prices.
- Steps: fetch directory → classify → fetch data → gate → score → fetch issuer holdings for eligible funds → **checks** → write `site/data/` → commit and push (then `pages.yml` deploys `site/` to GitHub Pages).
- **Checks before publishing.** If any fails, don't overwrite the latest data. Open a GitHub issue with the reason, and let the site show the stale banner.
  - ≥ 90% of classified funds fetched successfully.
  - No theme loses all its eligible funds only because of fetch errors.
  - Net-asset changes over ±50% day over day are listed in the run log (don't block).
  - The JSON validates against its schema.
- Commit only generated JSON. Don't commit raw API responses. Keep history snapshots small (compact JSON, one file per day).
- Run time target: under 15 minutes.
- **Stock prices** (the "Leading 10" tab, the 10-stock charts, the track record, 6.8, and the Charts tab, 6.9) have their own job, `.github/workflows/stocks.yml`, weekdays 23:30 UTC. Why: about 3,000 stocks and 980 ETFs at the throttle take around 30 minutes, too long for the refresh, and a failure there must not hold back the main data. If under half the stocks or funds get a price, it publishes nothing and yesterday's file stays. The candle files (about 200 MB) are not committed, because replacing them nightly would swell the git history: the job uploads them to a GitHub release named `candles`, and `pages.yml` adds them to the site on every deploy. If that download fails, the deploy stops and the site stays as it was. The company details follow as the last step (about 25 minutes, `python -m pipeline.info`), kept in the same release. That step may fail without holding back the prices; the site then keeps the previous details.

## 8. Hosting

- Public GitHub repo (free Pages needs one). The site is public; `noindex` stays.
- GitHub Pages, source **GitHub Actions**, deploying `site/` via `.github/workflows/pages.yml`.
- No secrets needed for Yahoo. The workflow needs `contents: write` and `issues: write` permissions only.

## 9. Re-screen (Claude Code, on request)

Triggered when user asks ("re-screen", or `/rescreen`). Procedure is in `.claude/commands/rescreen.md`. Summary:

1. Generate a re-screen report (`reports/rescreen-YYYY-MM-DD.md`) with:
   - New ETFs in the directory since the last re-screen: classified, excluded and unclassified.
   - **Possible misses:** unclassified ETFs whose name or Yahoo category suggests a theme (for example "Innovation", "Next", "Future", "Technology", or a category like "Miscellaneous Sector").
   - **Possible false positives:** classified funds that look non-thematic (for example "Blue Chip" matching "chip").
   - Themes with 0–1 eligible funds; themes with more than ~15 eligible funds (candidates to split).
   - Funds whose name matched two or more themes (rule order decided).
   - Missing issuer links; net-asset overrides older than 45 days; delisted funds.
   - Eligible funds without a working holdings source; holdings files older than 7 days; holding names that look like the same company but didn't match (candidates for `holding_aliases.yaml`); stocks the "Leading 10" lists found no price for (candidates for `stock_symbols.yaml`).
2. Propose config changes with a one-line reason each. Edit `config/` only. Don't change scoring code or section 5 unless user asks.
3. Run tests and the full pipeline locally. Summarize top-3 changes per theme (entered / left) caused by the config edits.
4. Commit to branch `rescreen/YYYY-MM-DD`, add a CHANGELOG entry, and **wait for user's approval before merging.**

## 10. Seed data (in `seed/` and `config/`)

- `config/themes.yaml` — the exact 44-theme taxonomy, exclusion regex, ticker overrides and excluded tickers used on 2026-10-06.
- `config/issuer_links.json` — issuer pages for the 97 funds shown on 2026-10-06.
- `config/aum_overrides.yaml` — issuer net assets for DISK, LAZR, NASA, PSOX, WELD (as of 2026-08-31).
- `seed/universe_2026-10-06.csv` — the 364 classified funds with theme and gate status. Use it as a regression baseline for the classifier.

## 11. Acceptance criteria

Method
- [ ] Unit tests with synthetic prices verify: window alignment (intersection of dates, no pre-start prices), exact elapsed days, annualization, ddof=1 volatility, percentile ties, neutral 0.5 for missing fee and unmeasured performance, sole-fund score = 100 when its fee is known.
- [ ] Classifier on today's directory reproduces `seed/universe_2026-10-06.csv` theme assignments for every ticker still listed. Any differences are listed and explained.
- [ ] Known cases: LAZR → Photonics & optics; MJ → Cannabis (override); a "Blue Chip" fund → excluded; a 2x leveraged fund → excluded.

Pipeline
- [ ] A manual workflow run completes in under 15 minutes and commits new data.
- [ ] Simulated Yahoo failure (adapter raising errors for 20% of funds) → nothing published, issue opened, site shows stale banner.
- [ ] Switching `data_source` to a stub adapter needs no code changes outside `pipeline/sources/`.

Site
- [ ] Momentum charts, compare and overlap work; no console errors.
- [ ] Overlap uses issuer holdings: unit test where fund A holds a local listing and fund B the ADR of the same company → counted as shared. NATO vs EUAD overlap includes Airbus and BAE Systems.
- [ ] Every eligible fund either has parsed issuer holdings or appears in the re-screen report as missing a holdings source.
- [ ] Usable at 1440 px and 390 px.
- [ ] The GitHub Pages URL loads the site after a push to `main` and after a refresh.

Process
- [ ] README covers setup (GitHub Pages), how to run locally, and how to re-screen.
- [ ] Don't commit or merge anything to `main` beyond the initial scaffold without user's review.

## 12. Out of scope (v1)

- Bid-ask spread and premium/discount data.
- Canadian (TSX) listings.
- Alerts or email digests.

## Appendix: section 5 rules in plain English, each with its reason

Section 5 is the source of truth. This explains it; the Help tab shows only a short summary.

### Which funds are screened

- Start with every ETF in the Nasdaq directory, except test issues. Why: it lists every US-traded ETF, so none is missed.
- Drop leveraged, inverse, option-income, buffer, bond, spot crypto and futures funds, plus a short list of tickers. Why: they don't simply hold a theme's companies, so comparing them would mislead.
- Sort funds into themes by name. The first matching rule wins, and fixes for single tickers beat the rules. Why: every fund has a name, and one match means one theme.
- Put each theme in one of four groups: Technology, Physical world, Social or Broad thematic. Why: it follows Morningstar, and four groups are easy to browse.

### How age is measured

- Age is the days between the first trade date and the last price date, divided by 365.25. Why: 365.25 counts leap years, so age in years doesn't drift.

### Gates: all four must pass, in this order

A fund that fails stays in the data and shows the first gate it failed.

- Price data: has a price history. If not: "No price data". Why: without prices there is no age, trading volume or return.
- Net assets: has a figure from some source. If not: "No net-asset data". Fallback sources are marked *. Why: size is 40% of the score, so a guess would distort the ranking.
- Size: at least \$70M, or \$25M if younger than 3 years. If not: "Under \$70M (established minimum)" or "Under \$25M (emerging minimum)". Why: tiny funds close more often. New funds get a lower bar because all start small.
- Liquidity: trades at least \$0.5M a day, averaged over 63 trading days. If not: "Under \$0.5M avg daily \$ volume". Why: thinly traded funds are hard to buy or sell at a fair price. 63 days smooths out a quiet week.

### Performance window: one per theme, shared by its funds

- Only eligible funds aged 0.5 years or more are measured. Younger ones are marked 🆕. Why: a few weeks of prices say little, and a new fund shouldn't shorten everyone's window.
- It ends on the last trading date all measured funds share. It starts at the newest one's launch, or 3 years before the end if that is later, moved to the next shared trading date. Why: everyone is judged over the same dates, and old markets don't dominate.
- Only dates that every measured fund traded on count. Why: returns and volatility then cover identical days.
- Its length L is the calendar days from start to end, divided by 365.25. Under 0.5 years, or with no measured funds, the theme is unmeasured. Why: less than six months is mostly noise, and saying so is more honest than ranking on it.

### The numbers

- Return = end price / start price − 1, using adjusted close. Why: adjusted close includes payouts, so income funds aren't marked down.
- Annualized return = (end price / start price)^(1/L) − 1, even for windows under a year. Why: it puts windows of different lengths on the same yearly scale.
- Volatility = sample standard deviation (n − 1) of daily log returns × √252. Why: it shows how bumpy the ride was. 252 is the trading days in a year.
- Ratio = annualized return / volatility. Higher is better. It is not the Sharpe ratio: no risk-free rate is subtracted. Why: it rewards return per unit of bumpiness, using only the funds' own prices.

### The score: 0 to 100, within one theme

- Each part is a percentile among the theme's eligible funds: rank / number of funds. Ties share the average rank. The best, or only, fund gets 1.0. Why: size, cost and return then share one scale, and one extreme fund can't swamp the rest.
- Score = 100 × (40% size + 20% cost + 40% performance). Size is net assets, cost is the expense ratio (lower is better), and performance is the ratio, among measured funds only. Why: big funds tend to last, and performance is the point. Cost counts less, but you pay it every year.
- A missing expense ratio or unmeasured performance gets a neutral 0.5. Unmeasured performance is marked †. Why: a fund is neither rewarded nor punished for what we can't see.
- Ties go to the larger fund. Why: with equal scores, the fund with more assets is the safer pick.
- Scores can't be compared across themes. Why: a score only ranks a fund against its own theme.
- Daily dollar volume is shown but not scored. Why: it rises with size, so size would count twice.

### Ranking output

- Top 3 per theme, with no minimum score. Why: the gates already drop weak funds, and a short list is easier to use.
- Themes are grouped, then ordered by their largest fund's net assets. Why: the themes with the most money in them come first.
- Themes where no fund passed are listed separately, with the reasons. Why: an empty theme should read as "nothing passed", not "forgotten".
