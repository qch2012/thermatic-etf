# Fear & Greed backtest: our gauge vs CNN, against QQQ

Run 2026-12-21 on branch `feat/fear-greed`. Research only. It changes nothing in the gauge or the screen.

## Question

Does our gauge (`pipeline/gauge.py`, SPEC 6.10) say anything about QQQ's next 1 or 3 months? And does it do better than CNN's index?

## Answer

Only **Extreme fear** (a score under 25) means anything, and ours is the stricter of the two:

- When ours read Extreme fear, QQQ averaged +12% over the next 3 months.
- When CNN's did, QQQ averaged +7.4%.

Fear, Neutral and Greed carry no signal on either gauge. Ours rests on only 5 separate scares, so treat it as a lean, not proof.

## Method

- **Data.** Yahoo daily adjusted closes over each fund's full history:
  - QQQ, plus the five market tickers the gauge uses: SPY, ^VIX, TLT, HYG, LQD.
  - All 375 screened funds in `site/data/screen.json`. Three had no data: CCML, MLCC, DICE.
- **CNN data.** From CNN's unofficial endpoint `production.dataviz.cnn.io/index/fearandgreed/graphdata/<start>`. It only accepts start dates from 2021 on; earlier ones give HTTP 500.
- **Our score.** Computed for every day with the gauge's own functions (`_market`, `_funds`, `_place`), so it matches what the site shows. The shipped score is rounded; the backtest uses it unrounded.
- **Outcome.** QQQ's return over the next 21 trading days (1 month) and the next 63 trading days (3 months). Results are grouped by the gauge's labels, using the same bands as `BANDS`.
- **Rank correlation.** Shows whether a higher score goes with a higher later return at all, across every day rather than just the extremes. Days next to each other share most of their future return, so the sample has far fewer independent data points than days. The "independent" column is days ÷ horizon.
- **Scares.** "Separate scares" are runs of Extreme fear days with more than 21 trading days between them.

## Result 1: our gauge alone, 2010-05 to 2026-12

The full 6-signal gauge, as shipped, over 4,180 days.

| Reading | Days | QQQ next 1 mo | Up | QQQ next 3 mo | Up |
|---|---|---|---|---|---|
| Extreme fear (<25) | 216 / 211 | +3.9% | 70% | **+11.1%** | 91% |
| Fear (25–44) | 1006 / 984 | +1.4% | 63% | +4.7% | 70% |
| Neutral (45–55) | 1486 / 1471 | +1.4% | 67% | +4.4% | 75% |
| Greed (56–75) | 1449 / 1449 | +1.5% | 71% | +4.4% | 78% |
| Extreme greed (76+) | 2 / 2 | too few | | too few | |
| All days | | +1.6% | | +4.8% | |

- In the Days column, the first number is for the 1-month test and the second for the 3-month test. The 3-month test drops the most recent days, whose 3 months haven't passed yet.
- The rank correlation is −0.03 at 1 month and −0.07 at 3 months, close to zero.
- There were 22 separate Extreme fear scares, including 2011, 2015, 2018, 2020, 2022, Aug 2024 and Mar 2025.
- The 4 market-only signals give nearly the same numbers (+11.4% after Extreme fear over 3 months, back to 2009-10). So Breadth and Strength add little.

## Result 2: ours vs CNN on the same days, 2021-01 to 2026-12

1,498 days on which both gauges and QQQ have data.

| | Ours | CNN |
|---|---|---|
| Days in Extreme fear | 43 | 198 |
| Separate Extreme fear scares | 5 | 14 |
| QQQ next 3 mo after Extreme fear | **+12.0%** (up 89%) | +7.4% (up 72%) |
| QQQ next 1 mo after Extreme fear | +2.1% (up 53%) | +3.0% (up 67%) |
| QQQ next 3 mo after Extreme greed | none | +1.2% (61 days) |
| Rank correlation, score vs 3-mo return | −0.07 | −0.04 |

On all days, QQQ averaged +4.0% over 3 months and +1.2% over 1 month. The two gauges' daily rankings correlate at 0.84.

Separate Extreme fear scares:

- **Ours:** 2022-04, 2022-09, 2024-08, 2025-03, 2026-11.
- **CNN:** the same five, plus nine milder ones: 2021-07, 2021-11, 2022-01, 2023-03, 2023-09, 2024-12, 2025-10, 2026-03, 2026-06.

Why ours is stricter: it scores each signal by how far it sits from its own two-year average, measured in standard deviations (σ). A mild dip doesn't get far from that average, so it doesn't reach Extreme fear.

## Limits

- **Few scares.** The edge over CNN rests on 5 scares. One bad scare would change it.
- **A rising market.** QQQ rose strongly over 2010–2026, which rewards buying dips. A long bear market would likely look worse.
- **Survivorship bias.** Breadth and Strength count only funds that exist today, because closed funds are missing. That likely makes past readings look a little greedier than they were.
- **A short CNN history.** CNN's history starts in 2021, so the head-to-head covers only about 6 years.
- **An incomplete scare.** The 2026-11 scare doesn't have its full 3 months yet, so only its earliest days count in the 3-month test.

## Reproducing

The scripts were scratch files, not kept in the repo:

1. **`fetch.py`.** Downloads the data above. For Yahoo it uses `period1=0&period2=1900000000&interval=1d`, because `range=max` returns monthly bars.
2. **`bt.py`.** Scores every day with the gauge's functions and groups QQQ's later returns by label.
3. **`cmp.py`.** Repeats that for ours and CNN's on the days both have data.

## Follow-up, 2026-12-21: depth, backwardation and when to buy

For the top-bar chip (SPEC 6.10). Uses the 4 market signals only (Result 1 shows they give nearly the same numbers), QQQ, 2010-05 to 2026-12. Scratch scripts, not kept.

**When to buy.** The table above averages every Extreme fear day. Buying on a given day gives:

| Buy QQQ when… | 1 month later | 3 months later |
|---|---|---|
| Extreme fear first appears (23 scares) | +2.7% (65% up) | +5.7% (86% up) |
| The score leaves Extreme fear, every exit (63) | +2.4% (68% up) | +7.5% (88% up) |
| Any day | +1.5% (67% up) | +4.8% (76% up) |

An earlier count that used only each scare's *last* exit looked far better (+7.4% after a month, up 22 of 22), but that exit is only known afterwards: in 34 of 63 exits Extreme fear came back within 10 days. So the chip has no "fear easing" state.

**Depth.** Extreme fear days by score: 17–24 → +8.4% over 3 months (91% up, 125 days); 9–16 → +12.8% (95%, 62 days); 0–8 → +18.8% (100%, 43 days, about 5 scares). Without the 0–100 cap, the signals' average reached 5.8σ in COVID (16 Mar 2020, QQQ's lowest close). In all 7 scares that passed 4σ (Aug 2011, Oct 2014, Aug 2015, Dec 2018, Mar 2020, Aug 2024, Apr 2025), QQQ's low came 0–9 trading days after the σ peak. Mild scares (up to 2.5σ) were mixed: the low came up to 93 trading days later (2022).

**VIX backwardation** (VIX above VIX3M). Every day in the state, QQQ over the next 3 months:

| | Days | 3 months later |
|---|---|---|
| Extreme fear and backwardation | 156 | +13.2% (94% up) |
| Extreme fear only | 74 | +8.1% (93% up) |
| Backwardation only | 169 | +7.7% (77% up) |
| Neither | 3,787 | +4.3% (75% up) |

Backwardation alone did little better than an average day (its worst cases were in the 2022 bear market), and buying on the day it starts or ends matched an average day, so it is shown only as ●● on the Extreme fear chip.

**Limits.** As above: few scares, a rising market, and the 2022 bear market is where all of these did worst.
