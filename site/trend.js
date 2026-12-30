// Momentum board (SPEC 6.8). Reads each fund's `trend` returns from screen.json; display only, never scored.
// Colour depth = return / cap, so a 10% month and a 50% year both read as a strong move.
const TREND_PERIODS = [['1m', '1M', 0.1], ['3m', '3M', 0.2], ['6m', '6M', 0.3], ['ytd', 'YTD', 0.3], ['1y', '1Y', 0.5]];

// Each bucket compares last month with the last 3 months. Order = grid order.
const BUCKETS = [
  ['Rising', 'Up over 1 month and over 3 months.'],
  ['Recovering', 'Up last month, but not enough to make up the fall before it: still down over 3 months.'],
  ['Fading', 'Down last month, but still up over 3 months. Losing momentum.'],
  ['Falling', 'Down over 1 month and over 3 months.'],
  ['Flat', 'Moved less than 0.25σ last month (under a quarter of a typical month for its volatility), too little to call a direction.'],
];
const FLAT = 0.02;  // fallback when rv63 is absent (older screen.json)
const FLAT_SIGMA = 0.25;  // under 0.25σ the 1M sign is noise; balances high- and low-vol themes (SPEC 6.8)
const RV_KEYS = ['rv63', 'rv126', 'rv252'];
const SIGMA_CAP = 2;  // full tile shade at ±2σ when sorting by risk-adjusted return

// Green for gains, red for losses; alpha grows with the move and stops at 0.6 so the text stays readable.
function trendShade(value, cap) {
  if (value == null) return '';
  const alpha = Math.min(Math.abs(value) / cap, 1) * 0.6;
  return value >= 0 ? `rgba(26, 140, 60, ${alpha.toFixed(2)})` : `rgba(200, 40, 40, ${alpha.toFixed(2)})`;
}

const median = values => {
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return !sorted.length ? null : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// Theme return and realized volatility per period = median of its funds, so one wild fund can't drag the whole theme.
function themeTrend(funds) {
  const out = {};
  for (const key of [...TREND_PERIODS.flatMap(p => [p[0], `${p[0]}_prev`]), '1w', ...RV_KEYS]) {
    out[key] = median(funds.map(f => f.trend?.[key]).filter(v => v != null));
  }
  return out;
}

// Annualized realized volatility matched to the period (63d floor for 1M/3M, 126d for 6M, 252d for 1Y) and calendar days in it.
function matchedVol(trend, key = '1m', asOf = null) {
  const days = key === 'ytd'
    ? (asOf ? (Date.parse(asOf) - Date.parse(`${asOf.slice(0, 4) - 1}-12-31`)) / 864e5 : 182)
    : CHART_PERIODS.find(p => p[0] === key)?.[2];
  const vol = key === '1y' || (key === 'ytd' && days >= 270) ? (trend?.rv252 ?? trend?.rv126 ?? trend?.rv63)
    : key === '6m' || (key === 'ytd' && days >= 135) ? (trend?.rv126 ?? trend?.rv63)
    : trend?.rv63;
  return { vol: vol ?? null, days: days ?? null };
}

// Period return in units of its matched volatility: R / (RV * sqrt(T_years)). null when return or vol is missing.
function sigma(trend, key = '1m', asOf = null) {
  const r = trend?.[key];
  const { vol, days } = matchedVol(trend, key, asOf);
  if (r == null || !(vol > 0) || !(days > 0)) return null;
  return r / (vol * Math.sqrt(days / 365.25));
}

// Nudge scatter labels vertically when two labels sit too close horizontally and vertically.
function placeScatterLabels(items, minY, maxY, minGap = 16) {
  const placed = items.map(item => ({ ...item, ly: Math.max(minY, Math.min(maxY, item.y)) })).sort((a, b) => a.ly - b.ly);
  const overlapsX = (a, b) => a.x1 > b.x0 && b.x1 > a.x0;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < placed.length; i++) {
      for (let j = 0; j < i; j++) {
        if (overlapsX(placed[i], placed[j]) && placed[i].ly - placed[j].ly < minGap) {
          placed[i].ly = placed[j].ly + minGap;
        }
      }
    }
    for (let i = placed.length - 1; i >= 0; i--) {
      if (placed[i].ly > maxY) placed[i].ly = maxY;
      for (let j = i + 1; j < placed.length; j++) {
        if (overlapsX(placed[i], placed[j]) && placed[j].ly - placed[i].ly < minGap) {
          placed[i].ly = Math.max(minY, placed[j].ly - minGap);
        }
      }
    }
  }
  return placed;
}
// Scatter points for the Risk / Return chart: x = period 1σ volatility (%), y = period return (%), z = y / x (σ).
function riskReturnPoints(rows, key = '1m', asOf = null) {
  const out = [];
  for (const r of rows) {
    const ret = r.trend?.[key];
    const { vol, days } = matchedVol(r.trend, key, asOf);
    if (ret == null || !(vol > 0) || !(days > 0)) continue;
    const x = vol * Math.sqrt(days / 365.25) * 100, y = ret * 100;
    out.push({ theme: r.theme, x, y, z: y / x, vol: vol * 100 });
  }
  return out;
}

// How far a period's return (1M unless `key` says otherwise) moved in a week; null when either is unknown. An old bad week
// leaving the window also lifts it, so the tiles show the last 7 days (1w) next to it.
const improvement = (trend, key = '1m') => trend[key] == null || trend[`${key}_prev`] == null ? null : trend[key] - trend[`${key}_prev`];

// Arrow colour for that change: green better, red worse, stronger for a bigger change, full at 10 points. Never fainter than 0.4.
function arrowColor(change) {
  const alpha = 0.4 + 0.6 * Math.min(Math.abs(change) / 0.1, 1);
  return change >= 0 ? `rgba(0, 120, 45, ${alpha.toFixed(2)})` : `rgba(190, 20, 20, ${alpha.toFixed(2)})`;
}

// null when the theme is too new to have a 1M and 3M return.
function bucket(trend) {
  const last = trend['1m'], long = trend['3m'];
  if (last == null || long == null) return null;
  const z = sigma(trend, '1m');
  if (z != null ? Math.abs(z) < FLAT_SIGMA : Math.abs(last) < FLAT) return 'Flat';
  return last > 0 ? (long >= 0 ? 'Rising' : 'Recovering') : (long >= 0 ? 'Fading' : 'Falling');
}

// Chart periods: [key, button text, calendar days]. Days match the pipeline's trend (TREND_DAYS).
// YTD starts at the previous year's last close (Dec 31 or the last trading day before it).
const CHART_PERIODS = [['1m', '1M', 30], ['3m', '3M', 91], ['6m', '6M', 182], ['ytd', 'YTD', null], ['1y', '1Y', 365]];
const periodStart = (end, period) => {
  const days = CHART_PERIODS.find(p => p[0] === period)[2];
  return days ? new Date(Date.parse(end) - days * 864e5).toISOString().slice(0, 10) : `${end.slice(0, 4) - 1}-12-31`;
};

// Chart start: the period's start before `end`, or the first date all funds share when any of them is younger than that.
function chartStart(firstDates, end, period = '1y') {
  return [periodStart(end, period), ...firstDates].sort().at(-1);
}

// A price file from `start` (default one year before `end`) to `end`, rebased to 100 at the last close on or before start.
// null if it begins after start.
function rebaseYear(dates, closes, end, start = periodStart(end, '1y')) {
  let i = -1;
  while (i + 1 < dates.length && dates[i + 1] <= start) i++;
  if (i < 0 || !(closes[i] > 0)) return null;
  const last = dates.findLastIndex(d => d <= end);
  return { dates: dates.slice(i, last + 1), values: closes.slice(i, last + 1).map(v => v / closes[i] * 100) };
}

// A rebased line minus the benchmark's, in points: each day against the benchmark's last close on or before it.
function gapTo(line, base) {
  let i = 0;
  return { dates: line.dates, values: line.values.map((v, n) => {
    while (i + 1 < base.dates.length && base.dates[i + 1] <= line.dates[n]) i++;
    return v - base.values[i];
  }) };
}

// Leaders list: themes with a return for the period, best first, plus how many of them are up (zero counts as up).
function leaders(rows, key) {
  const ranked = rows.filter(r => r.trend[key] != null).sort((a, b) => b.trend[key] - a.trend[key]);
  return { ranked, up: ranked.filter(r => r.trend[key] >= 0).length };
}

// Theme vs the benchmark over the whole period, from its daily gaps (versus.json). A day, or the end, counts as ahead only when
// the gap is over 1 point, so a theme that just tracks the benchmark is Lagging. null without gaps.
const VERSUS_GROUPS = [
  ['Beating', 'Ahead most days and at the end'],
  ['Late jump', 'Ahead at the end, but not most days'],
  ['Faded', 'Ahead most days, but not at the end'],
  ['Lagging', 'Behind or level most days and at the end'],
];
function versusGroup(gaps) {
  if (!gaps?.length) return null;
  const ahead = gaps.filter(g => g > 0.01).length / gaps.length, end = gaps.at(-1);
  return { name: ahead > 0.5 ? (end > 0.01 ? 'Beating' : 'Faded') : (end > 0.01 ? 'Late jump' : 'Lagging'), ahead, end };
}

// How many of a theme's funds ended the period ahead of the benchmark (by more than 1 point). Split = at least a third of them on
// each side, so the median describes neither. null without a benchmark or with fewer than 2 funds old enough.
function fundSplit(funds, benchmarkTrend, key) {
  const values = funds.map(f => f.trend?.[key]).filter(v => v != null), total = values.length;
  if (benchmarkTrend?.[key] == null || total < 2) return null;
  const ahead = values.filter(v => v - benchmarkTrend[key] > 0.01).length;
  return { ahead, total, split: Math.min(ahead, total - ahead) * 3 >= total };
}

// Indexes of the best values (higher is better; null = no value). Empty when fewer than 2 funds have a value, since one has nothing to beat.
function bestOf(values) {
  const known = values.filter(v => v != null);
  if (known.length < 2) return [];
  const top = Math.max(...known);
  return values.flatMap((v, i) => v === top ? [i] : []);
}
const MAX_PICKED = 5;  // the chart has 5 line colours that all tell apart

// "All time frames": stocks ahead of a fund in all five periods, then in four, each group by average gap, at most 10. `funds`: tickers,
// best first, with their beating.json entries in `results`. A stock several funds hold counts once, against the fund where it was ahead in
// the most periods, the better-ranked fund on a tie.
const periodsAhead = gaps => gaps.filter(g => g > 0).length;  // null (too young) is not ahead
function allTimeRows(results, funds) {
  const best = new Map();
  for (const from of funds) {
    for (const s of results[from]?.steady?.top ?? []) {
      const ahead = periodsAhead(s.gaps);
      if (!(best.get(s.ticker)?.ahead >= ahead)) best.set(s.ticker, { ...s, from, ahead });
    }
  }
  return [...best.values()].sort((a, b) => b.ahead - a.ahead || b.average - a.average).slice(0, 10);
}

// A theme's track record (track.json months): each saved list's return, in equal amounts, next to the theme's median fund. `latest`: the
// newest month with returns. `total`: all months in a row. `ahead`: months ahead of the median fund. `beaten`: funds beaten in the
// latest month. null before the first return.
function trackRecord(months, theme) {
  const known = list => list.map(x => x.return).filter(v => v != null);
  const mean = list => known(list).length ? known(list).reduce((a, b) => a + b, 0) / known(list).length : null;
  const done = months.filter(m => m.themes[theme] && known(m.themes[theme].funds).length);
  if (!done.length) return null;
  const typical = done.map(m => median(known(m.themes[theme].funds)));
  const line = values => ({ latest: values.at(-1), total: values.includes(null) ? null : values.reduce((a, v) => a * (1 + v), 1) - 1 });
  const funds = known(done.at(-1).themes[theme].funds);
  const list = key => {
    const values = done.map(m => mean(m.themes[theme][key]));
    return { ...line(values), beaten: values.at(-1) == null ? null : funds.filter(v => values.at(-1) > v).length,
      ahead: values.filter((v, i) => v != null && v > typical[i]).length };
  };
  return { start: done[0].start, end: done.at(-1).end, months: done.length, funds: funds.length, leading: list('leading'), common: list('common'), typical: line(typical) };
}

// "CEREBRAS SYSTEMS INC CLASS A" -> "CEREBRAS SYSTEMS": without share class, listing type and legal form, so it fits on one line.
function shortStock(name) {
  const tail = /[\s,.\-]+(class [a-z]|cl(ass)?[ -][a-z]|[a-z] shares?|shs|adrs?( rep.*)?|ads|gdr|american depositary.*|depositary.*|spon(sored)?|unspon(sored)?|common( stock)?|ordinary( shares)?|ord|reg|npv|inc|incorporated|corp|corporation|co|company|plc|ltd|limited|llc|ag|se|sa|s\.a|spa|s\.p\.a|nv|n\.v|ab|asa|oyj)[.,]*$/i;
  let out = name.replace(/\s*\(.*?\)/g, '').trim();
  while (tail.test(out)) out = out.replace(tail, '');
  return out || name;
}

// The 10-stock chart: each listed stock's return in %, from the period's start to the file's last day. `file`: stock-prices/<theme>.json.
// Stocks are matched by company, or by Yahoo symbol for the "Leading 10". `left`: why a stock has no line.
function stockLines(file, stocks, period) {
  const end = file.dates.at(-1), start = periodStart(end, period), lines = [], left = [];
  stocks.forEach((s, i) => {
    const found = file.stocks.find(x => s.company ? x.company === s.company : x.ticker === s.ticker);
    const ticker = s.ticker ?? found?.ticker ?? s.name;
    const line = found && rebaseYear(file.dates.slice(-found.closes.length), found.closes, end, start);
    if (line) lines.push({ ticker, index: i, dates: line.dates, values: line.values.map(v => v - 100) });
    else left.push(`${ticker}: ${found ? 'too new' : 'no prices'}`);
  });
  return { end, lines, left };
}

if (typeof module !== 'undefined') module.exports = { stockLines, trackRecord, allTimeRows, shortStock, bestOf, MAX_PICKED, trendShade, themeTrend, matchedVol, sigma, riskReturnPoints, placeScatterLabels, bucket, improvement, arrowColor, versusGroup, fundSplit, leaders, rebaseYear, gapTo, chartStart, TREND_PERIODS };

let showInMomentum = null;  // set once the board is drawn; used by stocks.js

if (typeof document !== 'undefined' && document.getElementById('trend')) {
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const pct = v => v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
  const sig = v => v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}σ`;

  // Arrow for the week's change in a period's return, and the same in words; null until the pipeline has written <key>_prev.
  const changeArrow = (trend, key = '1m') => {
    const change = improvement(trend ?? {}, key);
    if (change == null) return null;
    const arrow = el('span', change >= 0 ? '▲' : '▼', 'arrow');
    arrow.style.color = arrowColor(change);
    return { arrow, text: `${TREND_PERIODS.find(p => p[0] === key)[1]} was ${pct(trend[`${key}_prev`])} a week ago, ${Math.abs(change * 100).toFixed(1)} points ${change >= 0 ? 'better' : 'worse'} now. Last 7 days ${pct(trend['1w'])}.` };
  };

  // Tooltip that shows at once, and on tap: the browser's own (title) needs the mouse held still, too slow for small targets.
  // `strong`: a bold start.
  const tip = (node, text, strong = '') => { node.dataset.tip = text; node.dataset.strong = strong; return node; };
  const tipBox = el('div', null, 'tip');
  tipBox.hidden = true;
  tipBox.setAttribute('role', 'tooltip');
  document.body.append(tipBox);
  const showTip = event => {
    const node = event.target.closest?.('[data-tip]');
    tipBox.hidden = !node?.isConnected;  // a click can redraw the button it was on
    if (tipBox.hidden) return;
    tipBox.replaceChildren(el('b', node.dataset.strong), node.dataset.tip);
    const at = node.getBoundingClientRect(), box = tipBox.getBoundingClientRect();
    tipBox.style.left = `${Math.max(8, Math.min(at.left, document.documentElement.clientWidth - box.width - 8))}px`;
    tipBox.style.top = `${at.bottom + box.height + 14 > innerHeight ? at.top - box.height - 8 : at.bottom + 8}px`;
  };
  document.addEventListener('mouseover', showTip);
  document.addEventListener('click', showTip);
  document.addEventListener('scroll', () => { tipBox.hidden = true; }, true);

  const returnCells = (row, trend) => {
    for (const [key, , cap] of TREND_PERIODS) {
      const cell = el('td', pct(trend?.[key]));
      cell.style.background = trendShade(trend?.[key], cap);
      const change = key === '1m' && changeArrow(trend);
      if (change) {
        const box = el('div', null, 'arrow-cell');
        box.append(change.arrow, el('span', pct(trend[key])));
        cell.replaceChildren(box);
        cell.title = change.text;
      }
      row.append(cell);
    }
  };

  // Chart over the chosen period (1M, 3M, 6M, YTD or 1Y) (or since the funds' first shared date, if one is younger), of some funds plus
  // the benchmark (dashed), each labelled at its end; no other lines. Lines are gaps to the benchmark, so it is flat at zero; without
  // a benchmark price file they are rebased to 100 instead. Used for a theme's ticked funds and for the defensive sectors.
  // With `theme` ({name, funds}) it also draws the theme's median gap, thick and shaded, and marks how every fund did.
  // When no fund covers the period, the median is taken from the chart's start instead, and the results are left out.
  // The period buttons redraw it. `period` is shared with the Leaders list: picking one in either place changes both,
  // and the choice carries over to the next chart opened.
  // Drawing and price loading are app.js's (loadPrices / chartSvg, shared globals).
  const BENCHMARK_COLOR = '#18232c';
  const LINE_COLORS = ['#00599b', '#c2570c', '#0e9f8e', '#8e1b57', '#8f7bea'];  // validated: all pairs tell apart, colour-blind too
  const THEME_COLOR = BENCHMARK_COLOR;  // thick and solid, against the benchmark's thin dashes
  const short = name => name.split(/,| & /)[0];  // "Genomics & gene editing" -> "Genomics", for the line ends
  const points = v => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
  let benchmark = null, benchmarkTrend = null, dataAsOf = null;  // screen.json `benchmark` (QQQ), its `benchmark_trend` and `data_as_of`
  let period = '1m';
  let redrawChart = null, redrawLeaders = null, redrawHoldings = null;  // the chart, Leaders list and holdings tab on the page, to follow a period change
  let versus = null;  // versus.json: each theme's daily gap to the benchmark; null when missing
  const versusText = v => `ahead of ${benchmark} on ${Math.round(v.ahead * 100)}% of days, ended ${Math.abs(v.end * 100).toFixed(1)} points ${v.end >= 0 ? 'ahead' : 'behind'}`;
  const versusWhy = name => VERSUS_GROUPS.find(g => g[0] === name)[1];
  const splitText = s => `${s.ahead} of ${s.total} funds ahead${s.split ? ' · split' : ''}`;
  // The theme's result as symbols: group name, share of days ahead as a bar (tick = half), where it ended, how many funds agree.
  // The words are in the tooltips.
  const versusStats = (v, split, dots) => {
    const days = Math.round(v.ahead * 100), end = v.end * 100, side = end > 1 ? 'up' : end < -1 ? 'down' : 'level';
    const stats = el('div', null, 'versus-stats');
    const bar = tip(el('span', null, 'versus-bar'), `Ahead of ${benchmark} ${days}% of days`);
    const fill = el('i');
    fill.style.width = `${days}%`;
    bar.append(fill);
    stats.append(tip(el('b', v.name), versusWhy(v.name)), bar, el('span', `${days}%`),
      tip(el('b', `${{ up: '▲', down: '▼', level: '≈' }[side]} ${points(end)}`, `versus-${side}`),
        `Ended ${points(end)} vs ${benchmark}${side === 'level' ? ' (level)' : ''}`));
    if (split) {
      dots.append(tip(el('span', `${split.split ? '◐ ' : ''}${split.ahead}/${split.total}`), splitText(split)));
      stats.append(dots);
    }
    return stats;
  };
  // One dot per fund, best first: ended ahead (green), level within 1 point (hollow) or behind (red). Ticker and numbers on hover.
  const versusDots = (lines, base) => {
    const results = lines.map(l => ({ ticker: l.ticker, ...versusGroup(gapTo(base, l).values.slice(1).map(v => -v / 100)) }))
      .filter(r => r.name).sort((a, b) => b.end - a.end);
    const dots = el('span', null, 'versus-dots');
    dots.append(...results.map(r => tip(el('i', null, r.end > 0.01 ? 'dot-up' : r.end < -0.01 ? 'dot-down' : 'dot-level'),
      ` · ${r.name}`, `${r.ticker} ${points(r.end * 100)}`)));
    return dots;
  };
  // A redraw replaces the period buttons: was one focused, and focus the chosen one in the new row (keyboard use).
  const onPeriods = box => Boolean(box.querySelector('.periods')?.contains(document.activeElement));
  const focusPeriod = buttons => buttons.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
  // `track`: the side panel's chart, redrawn when the list's period changes. The defensive sectors chart in the list is
  // rebuilt with the list instead, so it doesn't take that slot.
  const renderChart = async (box, funds, benchmark, label, theme = null, track = true, colors = LINE_COLORS) => {
    if (track) redrawChart = () => renderChart(box, funds, benchmark, label, theme);
    const token = box.dataset.token = String(Math.random());  // a later click wins over a slow load
    const refocus = onPeriods(box);
    box.replaceChildren(el('p', 'Loading chart…', 'note'));
    const gaps = theme && versus?.gaps[theme.name]?.[period], result = versusGroup(gaps);
    const tickers = funds.concat(benchmark ? [benchmark] : []);
    const files = (await Promise.allSettled(tickers.map(loadPrices))).map(r => r.status === 'fulfilled' ? r.value : null);
    const peers = theme && benchmark ? await Promise.all(theme.funds.map(f => loadPrices(f.ticker).catch(() => null))) : [];
    if (box.dataset.token !== token) return;
    const end = files.filter(Boolean).map(f => f.dates.at(-1)).sort().at(-1);
    // The theme's median covers the whole period, so next to it a younger fund is left out instead of shortening the chart.
    const start = result ? periodStart(end, period) : chartStart(files.slice(0, funds.length).filter(Boolean).map(f => f.dates[0]), end, period);
    const series = [], notes = [];
    tickers.forEach((ticker, i) => {
      const line = files[i] && rebaseYear(files[i].dates, files[i].adjusted_close, end, start);
      if (!line) return notes.push(`${ticker}: ${files[i] ? `no price on ${start}, not drawn` : 'no price file'}`);
      const isBenchmark = i === funds.length;
      series.push({ ticker, ...line, color: isBenchmark ? BENCHMARK_COLOR : colors[i], dash: isBenchmark });
    });
    if (!series.length) return box.replaceChildren(el('p', `No chart: ${notes.join('; ')}.`, 'note'));
    const base = series.find(s => s.dash);
    const lines = base ? series.map(s => ({ ...s, ...gapTo(s, base) })) : series;
    const own = lines.filter(s => !s.dash), only = theme?.funds.length === 1;
    const peerLines = !base ? [] : peers.map((f, i) => f && { ticker: theme.funds[i].ticker, ...rebaseYear(f.dates, f.adjusted_close, end, start) }).filter(l => l?.dates);
    if (peerLines.length) {
      if (only && own.length) lines.splice(lines.indexOf(own[0]), 1);  // the fund is the median: one line, not two on top of each other
      const peerGaps = peerLines.map(l => gapTo(base, l).values);  // benchmark minus fund, on the benchmark's days
      lines.unshift({ ticker: theme.name, short: short(theme.name), color: THEME_COLOR, area: true, bold: true, ...(result
        ? { dates: [base.dates[0], ...versus.dates[period]], values: [0, ...gaps.map(g => g * 100)] }
        : { dates: base.dates, values: base.dates.map((_, n) => -median(peerGaps.map(g => g[n]))) }) });
    }
    const full = result && peerLines.length;
    const name = CHART_PERIODS.find(p => p[0] === period)[1];
    const summary = `${label}${base ? ` minus ${benchmark}` : ''}, ${start === periodStart(end, period) ? (period === 'ytd' ? 'year to date' : `last ${name}`) : `from ${start} (first date all of them share, since one is younger than ${name})`} to ${end}, ${base ? 'in points' : 'rebased to 100'}.${notes.length ? ` ${notes.join('; ')}.` : ''}`;
    // Themes: names only, the end value is in the result line above (or here when there is none). Defensive sectors: each end value.
    const ending = v => base ? points(v) : v.toFixed(0);
    const legend = lines.map(s => `<li><i style="${s.dash ? `border-top:2px dashed ${s.color};height:0` : `background:${s.color}${s.bold ? ';height:5px' : ''}`}"></i>`
      + (s.bold ? `<b title="${esc(s.ticker)}: ${only ? `its only fund, ${esc(theme.funds[0].ticker)}` : `median of ${peerLines.length} fund${peerLines.length === 1 ? '' : 's'}`}">${esc(s.short)}</b>` : esc(s.ticker))
      + `${s.dash ? '' : theme && (full || !s.bold) ? '' : ` <b>${ending(s.values.at(-1))}</b>`}</li>`).join('');
    const buttons = el('div', null, 'periods');
    for (const [key, text] of CHART_PERIODS) {
      const button = el('button', text);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(key === period));
      button.addEventListener('click', () => { period = key; renderChart(box, funds, benchmark, label, theme); redrawLeaders?.(); redrawHoldings?.(); });
      buttons.append(button);
    }
    box.innerHTML = `<ul class="legend">${legend}</ul>${chartSvg(lines, base ? null : 100, summary, peerLines.length ? Math.max(56, 14 + short(theme.name).length * 7) : 56, track ? 720 : Math.max(640, Math.round((document.getElementById('trend-body')?.clientWidth || 720) - 36)))}`;
    box.prepend(buttons, ...(base ? [el('h3', `Performance vs ${benchmark}, in points`)] : []));
    if (refocus && document.activeElement === document.body) focusPeriod(buttons);  // unless the reader moved on while it loaded
    if (full) {
      box.querySelector('.legend').before(versusStats(result, fundSplit(theme.funds, benchmarkTrend, period), versusDots(peerLines, base)));
    }
    const shortened = start !== periodStart(end, period);
    if (shortened || notes.length) box.append(el('p', `${shortened ? `From ${start}, the first date all of them share. ` : ''}${notes.join('; ')}`.trim(), 'note'));
  };

  // Picked funds side by side (SPEC 6.8), one column each, best value per row in bold. Formatting and the issuer link are
  // app.js's (money / percent / tickerCell, shared globals).
  const COMPARE_ROWS = [
    ['Launched', f => f.first_trade_date ?? '—', f => f.first_trade_date ? -Date.parse(f.first_trade_date) : null],
    ['Net assets', f => money(f.net_assets), f => f.net_assets],
    ['Expense ratio', f => percent(f.expense_ratio), f => f.expense_ratio != null ? -f.expense_ratio : null],
    ['Avg daily $ volume (63 days)', f => money(f.dollar_volume), f => f.dollar_volume],
    // Never bold: more holdings is broader, not better.
    ['Holdings', (f, file) => file ? companyCount(file) : '—', () => null, 'Companies held, each counted once. Cash and swaps are left out. — = no full holdings list.'],
    ['Score', f => number(f.score, 1), f => f.score],
  ];
  const renderCompare = (box, funds, files) => {
    if (!funds.length) return box.replaceChildren(el('p', 'Tick a fund above to compare.', 'note'));
    const table = el('table', null, 'compare');
    table.append(el('caption', 'Bold = best in row'));
    const head = el('tr');
    head.append(el('th'));
    for (const fund of funds) {
      const th = Object.assign(el('th'), { scope: 'col', title: fund.name });
      th.append(tickerCell(fund));
      head.append(th);
    }
    table.createTHead().append(head);
    const body = table.createTBody();
    for (const [label, value, score, title = ''] of COMPARE_ROWS) {
      const row = el('tr');
      row.append(Object.assign(el('th', label), { scope: 'row', title }));
      const best = bestOf(funds.map(score));
      funds.forEach((fund, i) => {
        row.append(el('td', value(fund, files.find(file => file.ticker === fund.ticker)), best.includes(i) ? 'best' : ''));
      });
      body.append(row);
    }
    const scroll = el('div', null, 'table-scroll');
    scroll.append(table);
    box.replaceChildren(scroll);
  };

  // Overlap of each pair of ticked funds, highest first (overlap.js overlap / daysApart, shared globals): one row per pair,
  // as a matrix would show each number twice. Clicking a pair lists the shared companies.
  const renderOverlap = (box, funds, files) => {
    const share = v => `${(v * 100).toFixed(1)}%`;
    const fileOf = f => files.find(file => file.ticker === f.ticker);
    const have = funds.filter(fileOf), missing = funds.filter(f => !fileOf(f)).map(f => f.ticker);
    const left = missing.length ? ` · no holdings: ${missing.join(', ')}` : '';
    if (have.length < 2) return box.replaceChildren(el('p', `Overlap needs 2 ticked funds with full holdings${left}.`, 'note'));
    const pairs = have.flatMap((fa, i) => have.slice(i + 1).map(fb => {
      const a = fileOf(fa), b = fileOf(fb);
      return { fa, fb, a, b, result: overlap(a, b), gap: daysApart(a, b) > MAX_GAP_DAYS };
    })).sort((x, y) => y.result.value - x.result.value);
    const table = el('table', null, 'compare overlap');
    table.append(el('caption', `Holdings in common · yellow ≥ ${HIGH * 100}% · ⚠ dates over ${MAX_GAP_DAYS} days apart${left}`));
    const head = el('tr');
    ['Pair', 'Overlap', 'Shared stocks'].forEach(t => head.append(Object.assign(el('th', t), { scope: 'col' })));
    table.createTHead().append(head);
    const body = table.createTBody(), detail = el('div');
    for (const { fa, fb, a, b, result, gap } of pairs) {
      const row = el('tr', null, result.value >= HIGH ? 'high' : '');
      const button = Object.assign(el('button', `${fa.ticker} · ${fb.ticker}`, 'chart-link'), { type: 'button', title: 'Show or hide the shared companies' });
      button.setAttribute('aria-pressed', 'false');
      // A second click on the open pair hides its list again.
      button.addEventListener('click', () => {
        const open = button.getAttribute('aria-pressed') === 'true';
        table.querySelectorAll('button[aria-pressed=true]').forEach(x => x.setAttribute('aria-pressed', 'false'));
        if (open) return detail.replaceChildren();
        button.setAttribute('aria-pressed', 'true');
        renderShared(detail, fa, fb, result);
      });
      const name = el('td');
      name.append(button);
      const value = el('td', `${share(result.value)}${gap ? ' ⚠' : ''}`);
      if (gap) value.title = `Holdings as of ${a.as_of} and ${b.as_of}`;
      row.append(name, value, el('td', result.shared.length));
      body.append(row);
    }
    box.replaceChildren(table, detail);
  };
  const renderShared = (box, fa, fb, { value, shared }) => {
    const share = v => `${(v * 100).toFixed(2)}%`;
    const table = el('table', null, 'compare');
    table.append(el('caption', `${fa.ticker} and ${fb.ticker}: ${share(value)} overlap across ${shared.length} shared companies. The smaller of the two weights counts.`));
    const head = el('tr');
    ['Company', fa.ticker, fb.ticker, 'Counted'].forEach(t => head.append(Object.assign(el('th', t), { scope: 'col' })));
    table.createTHead().append(head);
    const body = table.createTBody();
    for (const x of shared) {
      const row = el('tr');
      [x.name, share(x.a), share(x.b), share(x.min)].forEach(t => row.append(el('td', t)));
      body.append(row);
    }
    const scroll = el('div', null, 'table-scroll');
    scroll.append(table);
    box.replaceChildren(scroll);
  };

  // Holdings under the chart: the theme's top 10 shared ones, or with `fund` that fund's own top 10 next to the theme average.
  // Averages use full holdings files only: a top 10 would count as 0 for stocks it leaves out.
  const loadHoldings = async funds => (await Promise.all(funds.filter(f => f.top_holdings).map(f =>
    fetch(`data/holdings/${f.ticker}.json`).then(r => (r.ok ? r.json() : null)).catch(() => null)))).filter(Boolean);

  // A holding's name on one line, linked to its chart; the full name is in the tooltip. `key`: Yahoo symbol or company key.
  const stockName = (name, key) => {
    const cell = Object.assign(el('td', null, 'stock-name'), { title: name });
    cell.append(chartLink(shortStock(name), key));
    return cell;
  };

  // Cell with one dot per period, green where the stock was ahead of the fund; the points are in the tooltip.
  const gapDots = (gaps, ticker) => {
    const dots = el('span', null, 'versus-dots'), cell = el('td');
    dots.append(...gaps.map(g => el('i', null, g == null ? 'dot-none' : g > 0 ? 'dot-up' : 'dot-level')));
    const words = gaps.map((g, k) => `${CHART_PERIODS[k][1]} ${g == null ? 'no data' : points(g * 100)}`).join(' · ');
    dots.setAttribute('role', 'img');
    dots.setAttribute('aria-label', `Points vs ${ticker}: ${words}`);
    cell.append(tip(dots, words, `vs ${ticker}, points: `));
    return cell;
  };

  // Row colour by how many of the five periods the stock was ahead in, and its key in the table's caption when a row has one.
  const AHEAD_TITLE = `One dot per time frame, ${CHART_PERIODS.map(p => p[1]).join(', ')}: green = ahead of the fund`;
  const periodClass = gaps => ({ 5: 'ahead-5', 4: 'ahead-4' })[periodsAhead(gaps)] ?? '';
  const periodCaption = (text, rows) => {
    const caption = el('caption', text);
    for (const [name, words] of [['ahead-5', 'all 5 time frames'], ['ahead-4', '4 of 5']]) {
      if (rows.some(s => periodClass(s.gaps) === name)) caption.append(el('span', words, `key ${name}`));
    }
    return caption;
  };

  // beating.json, loaded on first use.
  let beating = null;
  const loadBeating = async () => {
    beating ??= fetch('data/beating.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const data = await beating;
    if (!data) beating = null;
    return data;
  };
  const noReturns = fund => `No stock returns for ${fund.ticker}. They cover each theme's top 5 funds by score, updated each weekday evening.`;

  // The clicked fund's own "Leading 10": its holdings furthest ahead of it over the chosen period, ranked by the pipeline.
  const renderBeating = async (panel, fund) => {
    const token = panel.dataset.token = String(Math.random());  // a later click wins over a slow load
    panel.replaceChildren(el('p', 'Loading stock returns…', 'note'));  // never leave the other tab's table under this one
    const data = await loadBeating();
    if (panel.dataset.token !== token) return;
    const note = text => panel.replaceChildren(el('p', text, 'note'));
    if (!data) return note('Stock returns are unavailable right now.');
    const result = data.funds[fund.ticker], now = result?.periods[period];
    const name = CHART_PERIODS.find(p => p[0] === period)[1];
    if (!result) return note(noReturns(fund));
    if (!now) return note(`${fund.ticker} is younger than ${name}.`);
    const from = result.partial ? `Yahoo's top ${result.pool}` : `top ${result.pool}`;
    if (!now.priced) return note(`No ${name} prices for the ${from} holdings of ${fund.ticker}.`);
    const caption = `${now.ahead} of ${now.priced} stocks beat ${fund.ticker}'s ${pct(now.fund)} over ${name}`;
    if (!now.top.length) return note(caption);
    const table = el('table', null, 'heatmap beating');
    table.append(periodCaption(caption, now.top));
    const head = el('tr');
    ['#', 'Stock', 'Ticker', 'Ahead', 'Weight', name, 'Gap'].forEach(t => head.append(Object.assign(el('th', t), { scope: 'col' })));
    head.children[3].title = AHEAD_TITLE;
    head.children[6].title = `Points ahead of ${fund.ticker}`;
    table.createTHead().append(head);
    const body = table.createTBody();
    now.top.forEach((s, i) => {
      const row = el('tr', null, periodClass(s.gaps));
      [i + 1, stockName(s.name, s.ticker), s.ticker, gapDots(s.gaps, fund.ticker), `${(s.weight * 100).toFixed(2)}%`, pct(s.return), points((s.return - now.fund) * 100)].forEach(t => row.append(t.nodeType ? t : el('td', t)));
      body.append(row);
    });
    const scroll = el('div', null, 'table-scroll');
    scroll.append(table);
    panel.replaceChildren(scroll);
    return now.top;
  };

  // Return of each listed stock over the chosen period (the page's shared one). `listed`: promise of the tab's stocks.
  // `hidden`: tickers whose line is switched off, kept when the period changes.
  const stockFiles = new Map();
  const renderStockChart = async (box, theme, listed, hidden) => {
    const token = box.dataset.token = String(Math.random());
    if (!stockFiles.has(theme)) {
      stockFiles.set(theme, fetch(`data/stock-prices/${encodeURIComponent(theme)}.json`, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null));
    }
    const [file, stocks] = await Promise.all([stockFiles.get(theme), listed]);
    if (!file) stockFiles.delete(theme);  // a failed load can be retried
    if (box.dataset.token !== token) return;
    if (!stocks?.length) return box.replaceChildren();
    if (!file) return box.replaceChildren(el('p', 'Stock prices are unavailable right now.', 'note'));
    const buttons = el('div', null, 'periods');
    for (const [key, text] of CHART_PERIODS) {
      const button = Object.assign(el('button', text), { type: 'button' });
      button.setAttribute('aria-pressed', String(key === period));
      button.addEventListener('click', () => { period = key; redrawLeaders?.(); redrawChart?.(); redrawHoldings?.(); });
      buttons.append(button);
    }
    const { end, lines, left } = stockLines(file, stocks, period), name = CHART_PERIODS.find(p => p[0] === period)[1];
    // 5 colours that all tell apart, so stocks 6 to 10 reuse them dashed.
    const series = lines.map(l => ({ ...l, color: LINE_COLORS[l.index % 5], dash: l.index >= 5 }));
    // Legend, best first: each stock is a button that hides or shows its line. The rest keep their colours and rescale.
    const legend = el('div', null, 'legend'), plot = el('div'), all = el('button', null, 'all');
    all.type = 'button';
    const draw = () => {
      const shown = series.filter(s => !hidden.has(s.ticker));
      for (const button of legend.querySelectorAll('[data-ticker]')) button.setAttribute('aria-pressed', String(!hidden.has(button.dataset.ticker)));
      all.textContent = shown.length ? 'Hide all' : 'Show all';
      plot.innerHTML = shown.length ? chartSvg(shown, 0, `Return in % over ${name} to ${end}: ${shown.map(s => `${s.ticker} ${points(s.values.at(-1))}`).join(', ')}`,
        Math.max(56, ...shown.map(s => 14 + 7 * s.ticker.length))) : '<p class="note">Click a stock to show it.</p>';
      plot.querySelectorAll('text[fill]').forEach(t => { t.style.fill = t.getAttribute('fill'); });
    };
    for (const s of [...series].sort((a, b) => b.values.at(-1) - a.values.at(-1))) {
      const button = Object.assign(el('button'), { type: 'button', title: `Show or hide ${s.ticker}` });
      button.dataset.ticker = s.ticker;
      button.innerHTML = `<i style="${s.dash ? `border-top:3px dashed ${s.color};height:0` : `background:${s.color}`}"></i>${esc(s.ticker)} <b>${points(s.values.at(-1))}%</b>`;
      button.addEventListener('click', () => { if (!hidden.delete(s.ticker)) hidden.add(s.ticker); draw(); });
      legend.append(button);
    }
    all.addEventListener('click', () => {
      const hide = series.some(s => !hidden.has(s.ticker));
      for (const s of series) if (hide) hidden.add(s.ticker); else hidden.delete(s.ticker);
      draw();
    });
    legend.append(all);
    if (series.length) draw();
    const refocus = onPeriods(box);
    box.replaceChildren(buttons, el('h3', `Return over ${name}, in %`), ...(series.length ? [legend, plot] : []),
      el('p', `To ${end}, in USD with dividends.${left.length ? ` Not drawn: ${left.join(', ')}.` : ''}`, 'note'));
    if (refocus) focusPeriod(buttons);
  };

  // Stocks ahead in all five periods, then in four: of the clicked fund, or without one of the theme's top 5 (each against the fund named).
  // The same whatever period is chosen. Returns the all-five ones, so the chart shows only those.
  const renderSteady = async (panel, fund, theme) => {
    const token = panel.dataset.token = String(Math.random());
    panel.replaceChildren(el('p', 'Loading stock returns…', 'note'));
    const [data, track] = await Promise.all([loadBeating(), loadTrack()]);
    if (panel.dataset.token !== token) return;
    const note = text => panel.replaceChildren(el('p', text, 'note'));
    const funds = (fund ? [fund.ticker] : track?.now[theme]?.funds ?? []).filter(t => data?.funds[t]);
    if (!funds.length) return note(data && fund ? noReturns(fund) : 'Stock returns are unavailable right now.');
    const rows = allTimeRows(data.funds, funds), five = rows.filter(s => s.ahead === 5), many = funds.length > 1;
    const whom = many ? `one of ${funds.join(', ')}` : funds[0];
    if (!rows.length) return note(`No stock was ahead of ${whom} in 4 or 5 of the time frames.`);
    const table = el('table', null, 'heatmap beating');
    table.append(periodCaption(`Ahead of ${whom} in all 5 time frames, then in 4 · to ${data.funds[funds[0]].as_of} · ${five.length ? 'chart: all 5 only' : 'none in all 5, so no chart'}`, rows));
    const head = el('tr');
    for (const [text, title] of [['#', ''], ['Stock', ''], ['Ticker', ''], ['Ahead', AHEAD_TITLE], ...(many ? [['Fund', 'The fund it is ahead of']] : []), ['Weight', 'In that fund'],
      ['Avg gap', 'Points ahead of that fund, average of the time frames']]) head.append(Object.assign(el('th', text), { scope: 'col', title }));
    table.createTHead().append(head);
    const body = table.createTBody();
    rows.forEach((s, i) => {
      const row = el('tr', null, periodClass(s.gaps));
      row.append(el('td', i + 1), stockName(s.name, s.ticker), el('td', s.ticker), gapDots(s.gaps, s.from), ...(many ? [el('td', s.from)] : []),
        el('td', `${(s.weight * 100).toFixed(2)}%`), el('td', points(s.average * 100)));
      body.append(row);
    });
    const scroll = el('div', null, 'table-scroll');
    scroll.append(table);
    panel.replaceChildren(scroll);
    return five;
  };

  // The theme's "Leading 10" over the chosen period, picked by the pipeline (track.json): stocks furthest ahead of its top 5 funds,
  // whatever is ticked. The track record's saved picks always use 6 months.
  let track = null;
  const loadTrack = async () => {
    track ??= fetch('data/track.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const data = await track;
    if (!data) track = null;
    return data;
  };
  const renderLeading = async (panel, theme) => {
    const token = panel.dataset.token = String(Math.random());
    panel.replaceChildren(el('p', 'Loading leading stocks…', 'note'));
    const data = await loadTrack();
    if (panel.dataset.token !== token) return;
    const funds = data?.now[theme]?.funds, now = data?.now[theme]?.periods?.[period];
    const name = CHART_PERIODS.find(p => p[0] === period)[1];
    if (!now) return panel.replaceChildren(el('p', 'Leading stocks are unavailable right now.', 'note'));
    const without = now.left.length ? ` · no ${name} stock returns: ${now.left.join(', ')}` : '';
    if (!now.stocks.length) return panel.replaceChildren(el('p', `No leading stocks over ${name}${without}`, 'note'));
    const table = el('table', null, 'heatmap beating');
    const size = funds.length, one = size === 1;  // with one fund, which fund and how many hold it say nothing
    table.append(periodCaption(one ? `${name} to ${data.as_of}`
      : `Furthest ahead of ${funds.filter(t => !now.left.includes(t)).join(', ')}, picked in turn · ${name} to ${data.as_of}${without}`, now.stocks));
    const head = el('tr');
    const column = (text, title = '') => head.append(Object.assign(el('th', text), { scope: 'col', title }));
    ['#', 'Stock', 'Ticker'].forEach(t => column(t));
    column('Ahead', AHEAD_TITLE);
    if (!one) column('Fund', 'The fund it was picked from, which the gap and dots are measured against');
    column('Gap', `Points ahead of ${one ? funds[0] : 'that fund'} over ${name}`);
    column('Weight', one ? '' : `Average over the theme's top ${size} funds`);
    if (!one) column('Held by', `How many of the theme's top ${size} funds hold it; ⚠ = only one, so it may not represent the theme`);
    table.createTHead().append(head);
    const body = table.createTBody();
    now.stocks.forEach((s, i) => {
      const row = el('tr', null, periodClass(s.gaps)), alone = s.held === 1 && !one;
      row.append(el('td', i + 1), stockName(s.name, s.ticker), el('td', s.ticker), gapDots(s.gaps, s.from));
      [...(one ? [] : [s.from]), points(s.lead * 100), s.average == null ? '—' : `${(s.average * 100).toFixed(2)}%`,
        ...(one ? [] : [`${s.held} of ${size}${alone ? ' ⚠' : ''}`])].forEach(t => row.append(el('td', t)));
      if (alone) row.lastChild.title = 'Held by only one of these funds, so it may not represent the theme';
      body.append(row);
    });
    const scroll = el('div', null, 'table-scroll');
    scroll.append(table);
    panel.replaceChildren(scroll);
    return now.stocks;
  };

  // The monthly track record of both lists, under them. The saved picks are listed too, since they differ from today's lists.
  const renderTrack = async (box, theme) => {
    const data = await loadTrack();
    const saved = data?.months.filter(m => m.themes[theme]) ?? [];
    if (!saved.length) return box.replaceChildren();
    const record = trackRecord(saved, theme), last = saved.at(-1), parts = [];
    if (record) {
      const table = el('table', null, 'heatmap beating');
      table.append(el('caption', `Track record ${record.start} to ${record.end} · equal amounts, new picks monthly, before trading costs`));
      const head = el('tr');
      ['List', 'Latest month', 'Since start', 'Funds beaten', 'Months ahead'].forEach(t => head.append(Object.assign(el('th', t), { scope: 'col' })));
      head.children[3].title = 'In the latest month';
      head.children[4].title = 'Months it returned more than the typical fund';
      table.createTHead().append(head);
      const body = table.createTBody();
      for (const [name, r, title] of [['Leading 10', record.leading, ''], ['Top 10 by weight', record.common, 'Common holdings of the theme\'s top 5 funds, whatever is ticked'],
        ['Typical fund', record.typical, 'Median of the theme\'s top 5 funds']]) {
        const row = el('tr');
        row.append(Object.assign(el('td', name), { title }));
        [pct(r.latest), pct(r.total), r.beaten == null ? '—' : `${r.beaten} of ${record.funds}`, r.ahead == null ? '—' : `${r.ahead} of ${record.months}`].forEach(t => row.append(el('td', t)));
        body.append(row);
      }
      const scroll = el('div', null, 'table-scroll');
      scroll.append(table);
      parts.push(scroll);
    } else parts.push(el('p', `Track record: picks saved ${last.date}. Returns start at the next trading day's close and show the day after that.`, 'note'));
    const picks = el('details');
    picks.append(el('summary', `Picks saved ${last.date}`));
    for (const [name, key] of [['Leading 10', 'leading'], ['Top 10 by weight', 'common']]) {
      picks.append(el('p', `${name}: ${last.themes[theme][key].map(s => s.return == null ? s.ticker : `${s.ticker} ${pct(s.return)}`).join(', ') || 'none'}`, 'note'));
    }
    box.replaceChildren(...parts, picks);
  };

  // The holdings as tabs in one place: the top 10 (the clicked fund's, or the ticked funds' common ones), and "Leading 10"
  // (the clicked fund's, or the theme's), which a tick box filters to the steadiest stocks. The track record sits under the first two theme-wide lists.
  let holdingsTab = 'top', allTime = false, stockChartOpen = false;  // kept when another fund is clicked
  const renderHoldings = (box, funds, files, fund, theme) => {
    const tabs = [['top', fund ? 'Top 10 holdings' : 'Top 10 common holdings'], ['leading', 'Leading 10']];
    const list = el('div', null, 'periods'), panel = el('div'), record = el('div', null, 'track-record');
    const bar = el('div', null, 'holdings-bar'), chart = el('div', null, 'trend-chart');
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', fund ? `${fund.ticker} holdings` : 'Holdings');
    panel.id = 'holdings-panel';
    panel.setAttribute('role', 'tabpanel');
    const chartButton = Object.assign(el('button', null, 'chart-toggle'), { type: 'button', title: 'Performance chart of these stocks' });
    chartButton.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 1.5v13h13M4 10.5l3-3.5 2.5 2L14 4"/></svg>';
    chartButton.setAttribute('aria-label', chartButton.title);
    // Inside Leading 10: only the steadiest stocks, and their chart. Unticked: back to the period's list.
    const allTimeBox = Object.assign(el('input'), { type: 'checkbox' }), allTimeRow = el('label', null, 'all-time');
    allTimeRow.append(allTimeBox, 'Only stocks ahead in all time frames (5 of 5, then 4 of 5)');
    allTimeBox.addEventListener('change', () => {
      allTime = allTimeBox.checked;
      if (allTime) stockChartOpen = true;
      show('leading');
    });
    const hidden = new Set();
    let listed = null;  // promise of the stocks in the open tab
    const drawChart = () => {
      chartButton.setAttribute('aria-pressed', String(stockChartOpen));
      chart.hidden = !stockChartOpen;
      return stockChartOpen ? renderStockChart(chart, theme, listed, hidden) : null;
    };
    chartButton.addEventListener('click', () => { stockChartOpen = !stockChartOpen; drawChart(); });
    const show = key => {
      holdingsTab = key;
      for (const button of list.children) {
        const on = button.id === `holdings-${key}`;
        button.setAttribute('aria-selected', String(on));
        button.tabIndex = on ? 0 : -1;
      }
      panel.setAttribute('aria-labelledby', `holdings-${key}`);
      panel.dataset.token = '';  // drops a stock returns load still under way
      const steady = key === 'leading' && allTime;
      allTimeRow.hidden = key !== 'leading';
      allTimeBox.checked = allTime;
      const loadList = () => { listed = Promise.resolve(steady ? renderSteady(panel, fund, theme)
        : key === 'leading' ? (fund ? renderBeating(panel, fund) : renderLeading(panel, theme)) : renderHoldingsTable(panel, funds, files, fund)); };
      const ownPeriod = key === 'leading' && !steady;  // a list per period; the other two stay the same
      redrawHoldings = ownPeriod ? () => { loadList(); return drawChart(); } : drawChart;
      record.hidden = steady || fund != null;  // those two lists are the fund's own
      if (!ownPeriod) loadList();
      return Promise.all([redrawHoldings(), listed]);
    };
    for (const [key, text] of tabs) {
      const button = Object.assign(el('button', text), { type: 'button', id: `holdings-${key}` });
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', panel.id);
      button.addEventListener('click', async () => { await show(key); box.scrollIntoView({ block: 'nearest' }); });
      list.append(button);
    }
    list.addEventListener('keydown', event => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const now = [...list.children].findIndex(b => b.getAttribute('aria-selected') === 'true');
      show(tabs[(now + step + tabs.length) % tabs.length][0]);
      list.querySelector('[aria-selected=true]').focus();
    });
    bar.append(list, chartButton);
    box.replaceChildren(bar, allTimeRow, chart, panel, record);
    renderTrack(record, theme);
    show(holdingsTab);
  };

  const renderHoldingsTable = (box, funds, files, fund = null) => {
    const share = v => `${(v * 100).toFixed(2)}%`;
    const missing = funds.filter(f => !files.some(file => file.ticker === f.ticker)).map(f => f.ticker);
    const left = missing.length ? ` · no holdings: ${missing.join(', ')}` : '';
    let stocks, caption, columns, last;
    if (fund) {
      const full = files.find(f => f.ticker === fund.ticker);
      stocks = fundHoldings(full ?? { ticker: fund.ticker, holdings: fund.partial_holdings ?? [] }, files);
      if (!stocks.length) return box.replaceChildren(el('p', `Holdings unavailable for ${fund.ticker}.`, 'note'));
      caption = `${fund.ticker} top ${stocks.length}, ${full ? full.as_of : 'Yahoo, undated'}${fund.reference ? '' : ` · avg of ${files.length} ticked${left}`}`;
      columns = fund.reference ? ['Weight'] : [`${fund.ticker} weight`, 'Ticked avg'];  // a sector fund has no ticked funds next to it
      last = s => files.length ? share(s.average) : '—';
    } else {
      stocks = commonHoldings(files);
      if (!stocks.length) return box.replaceChildren(el('p', files.length ? 'No stock is held by 2 or more of these funds.' : 'Full holdings unavailable for these funds.', 'note'));
      caption = files.length > 1
        ? `Top ${stocks.length} common holdings · avg of ${files.length} ticked${left}`
        : `${files[0].ticker} top ${stocks.length}, the only ticked fund with holdings${left}`;
      columns = [files.length > 1 ? 'Avg weight' : 'Weight', 'Held by'];
      last = s => `${s.held} of ${files.length}`;
    }
    const table = el('table', null, 'heatmap');
    table.append(el('caption', caption));
    const head = el('tr');
    ['#', 'Stock', 'Ticker', ...columns].forEach(t => head.append(el('th', t)));
    table.createTHead().append(head);
    const body = table.createTBody();
    stocks.forEach((s, i) => {
      const row = el('tr');
      row.append(el('td', i + 1), stockName(s.name, s.company), el('td', s.ticker ?? '—'), el('td', share(s.weight)), ...(columns.length > 1 ? [el('td', last(s))] : []));
      body.append(row);
    });
    box.replaceChildren(table);
    return stocks;
  };

  // Close the right detail pane so the Momentum board returns to full width.
  const closeDetail = () => {
    const detail = document.getElementById('trend-detail');
    if (detail.hidden) return;
    selected = null;
    redrawChart = null;
    redrawHoldings = null;
    detail.hidden = true;
    detail.replaceChildren();
    document.querySelectorAll('#trend-body .tile[aria-pressed=true]').forEach(t => t.setAttribute('aria-pressed', 'false'));
    redrawLeaders?.();
  };
  const closeDetailButton = () => {
    const btn = Object.assign(el('button', '×', 'trend-side-close'), { type: 'button', title: 'Close details (Esc)' });
    btn.setAttribute('aria-label', 'Close details');
    btn.addEventListener('click', closeDetail);
    return btn;
  };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDetail(); });

  // Breakdown for one theme: the eligible-fund median, then its eligible funds by rank (top 3 highlighted), each with a tick box.
  // The ticked funds (top 3 by score at first, at most MAX_PICKED) drive the chart, the compare and overlap tables and the holdings.
  // Clicking a ticker ticks it and shows its own top 10. `focus`: a fund to select on opening.
  const renderDetail = (theme, all, eligibleCount, trend, focus = null) => {
    all = all.filter(f => f.status === 'Eligible').sort((a, b) => a.rank - b.rank);
    const detail = document.getElementById('trend-detail');
    const wasHidden = detail.hidden;
    detail.hidden = false;
    if (wasHidden) redrawLeaders?.();
    const ticked = new Set(all.slice(0, 3).map(f => f.ticker));
    let picked = null;
    const table = el('table', null, 'heatmap');
    table.append(el('caption', `${theme} · ${eligibleCount} fund${eligibleCount === 1 ? '' : 's'} · tick up to ${MAX_PICKED} to compare`));
    const head = el('tr');
    ['Rank', 'Fund', ...TREND_PERIODS.map(p => p[1])].forEach(t => head.append(el('th', t)));
    table.createTHead().append(head);
    const body = table.createTBody();
    const median = el('tr', null, 'median');
    median.append(el('td'), el('td', 'Median (eligible)'));
    returnCells(median, trend);
    body.append(median);
    const boxes = new Map(), buttons = new Map();
    const limit = el('p', null, 'note');
    // Returns false when the limit stops the tick.
    const setTick = (fund, on) => {
      limit.textContent = '';
      if (on && !ticked.has(fund.ticker) && ticked.size >= MAX_PICKED) {
        limit.textContent = `Up to ${MAX_PICKED} funds: untick one first.`;
        boxes.get(fund.ticker).checked = false;
        return false;
      }
      if (on) ticked.add(fund.ticker); else ticked.delete(fund.ticker);
      if (!on && picked === fund) picked = null;
      boxes.get(fund.ticker).checked = on;
      return true;
    };
    for (const fund of all) {
      const row = el('tr', null, fund.rank <= 3 ? 'top' : '');
      row.append(el('td', fund.rank));
      const box = Object.assign(el('input'), { type: 'checkbox', checked: ticked.has(fund.ticker) });
      box.setAttribute('aria-label', `Compare ${fund.ticker}`);
      box.addEventListener('change', () => { setTick(fund, box.checked); refresh(); });
      const pick = Object.assign(el('button', fund.ticker, 'chart-link'), { type: 'button', title: `${fund.name}: compare, and show its top 10 holdings and the ones beating it` });
      pick.setAttribute('aria-pressed', 'false');
      pick.addEventListener('click', () => { if (setTick(fund, true)) { picked = fund; refresh(true); } });
      boxes.set(fund.ticker, box);
      buttons.set(fund.ticker, pick);
      const cell = el('td', null, 'pick');
      cell.append(box, pick);
      row.append(cell);
      returnCells(row, fund.trend);
      body.append(row);
    }
    const chart = el('div', null, 'trend-chart');
    const compare = el('div', null, 'snapshot-box');
    const overlaps = el('div', null, 'snapshot-box');
    const holdings = el('div', null, 'snapshot-box');
    detail.replaceChildren(closeDetailButton(), table, limit, chart, compare, overlaps, holdings);
    const loading = loadHoldings(all);
    const refresh = (reveal = false) => {
      const funds = all.filter(f => ticked.has(f.ticker));
      for (const [ticker, button] of buttons) button.setAttribute('aria-pressed', String(ticker === picked?.ticker));
      const charted = renderChart(chart, funds.map(f => f.ticker), benchmark, funds.length ? funds.map(f => f.ticker).join(', ') : 'No funds ticked', { name: theme, funds: all });
      compare.replaceChildren(el('p', 'Loading holdings…', 'note'));
      overlaps.replaceChildren(el('p', 'Loading holdings…', 'note'));
      holdings.replaceChildren(el('p', 'Loading holdings…', 'note'));
      loading.then(files => {
        if (!holdings.isConnected) return;  // another theme was opened meanwhile; don't take over its period changes
        const mine = files.filter(file => ticked.has(file.ticker));
        renderCompare(compare, funds, mine);
        renderOverlap(overlaps, funds, mine);
        renderHoldings(holdings, funds, mine, picked, theme);
        if (reveal) charted.finally(() => holdings.scrollIntoView({ block: 'nearest' }));  // the chart above would push it back down
      });
    };
    const focused = focus && all.find(f => f.ticker === focus);
    if (focused && setTick(focused, true)) picked = focused;
    refresh();
  };

  // Defensive sector funds (config/settings.yaml `reference`): compared against the themes, never scored.
  // Under the chart: the holdings of the clicked one (`ticker`), in the same tabs as a theme's. Clicking another ticker switches to it.
  const renderReference = (reference, ticker) => {
    const holdings = el('div', null, 'snapshot-box'), picks = [];
    const pick = async chosen => {
      const token = holdings.dataset.token = String(Math.random());
      picks.forEach(b => b.setAttribute('aria-pressed', String(b.textContent === chosen)));
      const file = await fetch(`data/holdings/${chosen}.json`).then(r => (r.ok ? r.json() : null)).catch(() => null);
      if (holdings.dataset.token !== token || !holdings.isConnected) return;
      const fund = { ticker: chosen, reference: true };
      renderHoldings(holdings, [fund], file ? [file] : [], fund, chosen);
    };
    const table = el('table', null, 'heatmap');
    table.append(el('caption', 'Defensive sectors'));
    const head = el('tr');
    ['Sector', 'Fund', ...TREND_PERIODS.map(p => p[1])].forEach(t => head.append(el('th', t)));
    table.createTHead().append(head);
    const body = table.createTBody();
    for (const r of reference) {
      const row = el('tr');
      const button = Object.assign(el('button', r.ticker, 'chart-link'), { type: 'button', title: `Show ${r.ticker}'s top 10 and leading 10 stocks` });
      button.addEventListener('click', () => pick(r.ticker));
      picks.push(button);
      const cell = el('td');
      cell.append(button);
      row.append(el('td', r.label), cell);
      returnCells(row, r.trend);
      body.append(row);
    }
    if (benchmarkTrend) {  // the growth benchmark, to compare against
      const row = el('tr', null, 'benchmark');
      row.append(el('td', 'Benchmark'), el('td', benchmark));
      returnCells(row, benchmarkTrend);
      body.append(row);
    }
    const chart = el('div', null, 'trend-chart');
    const detail = document.getElementById('trend-detail');
    const wasHidden = detail.hidden;
    detail.hidden = false;
    if (wasHidden) redrawLeaders?.();
    detail.replaceChildren(closeDetailButton(), table, chart, holdings);
    renderChart(chart, reference.map(r => r.ticker), benchmark, 'Defensive sectors');
    pick(ticker);
  };

  // One clickable tile; `onClick` fills the detail table below the board.
  // `key` / `cap`: which return the number and colour show (the list's chosen period; 1M for the defensive sectors).
  // `bySigma`: show volatility-adjusted σ as the primary value (and shade by σ) with raw % alongside.
  // The arrow sits on the name line with the week-ago numbers in its tooltip, to keep the tiles short.
  const tile = (name, trend, extra, onClick, key = '1m', cap = 0.1, bySigma = false) => {
    const button = el('button', null, 'tile');
    button.type = 'button';
    button.setAttribute('aria-pressed', 'false');
    button.dataset.theme = name.replace(/^\d+\. /, '');  // Leaders tiles read "1. Water"
    const z = sigma(trend, key, dataAsOf), { vol } = matchedVol(trend, key, dataAsOf);
    const volNote = z != null && vol != null ? ` (${sig(z)}, ${Math.round(vol * 100)}% vol)` : '';
    button.title = `1M ${pct(trend['1m'])} · 3M ${pct(trend['3m'])}${volNote}. Click for details.`;
    const showSigma = bySigma && z != null;
    button.style.background = showSigma ? trendShade(z, SIGMA_CAP) : trendShade(trend[key], cap);
    const line = el('span', null, 'line'), change = changeArrow(trend, key);
    line.append(el('span', name, 'name'), el('span', showSigma ? sig(z) : pct(trend[key]), 'value'));
    const tag = showSigma ? [pct(trend[key]), extra].filter(Boolean).join(' · ') : extra;
    if (tag) line.append(el('span', tag, 'tag'));
    button.append(line);
    if (change) button.title = `${change.text} ${button.title}`;
    if (change) {
      change.arrow.title = `${change.arrow.textContent} from ${pct(trend[`${key}_prev`])} · 1W ${pct(trend['1w'])}`;
      line.append(change.arrow);
    }
    button.addEventListener('click', () => {
      if (selected === button.dataset.theme && !document.getElementById('trend-detail').hidden) {
        closeDetail();
        return;
      }
      selected = button.dataset.theme;
      document.querySelectorAll('#trend-body .tile[aria-pressed=true]').forEach(t => t.setAttribute('aria-pressed', 'false'));
      button.setAttribute('aria-pressed', 'true');
      onClick();
      // Wide screens: the panel sits beside the tiles. Narrow screens stack it below, so bring it into view there.
      const detail = document.getElementById('trend-detail');
      const box = detail.getBoundingClientRect();
      if (box.top > innerHeight || box.bottom < 0) detail.scrollIntoView({ block: 'start' });
    });
    return button;
  };

  // Leaders: every theme in one list, best return first, for the chosen period. The buttons re-sort it in place
  // and redraw the chart in the side panel over the same period.
  // Chart under the Leaders tiles: toggle between "Lines" (daily gap to QQQ in points) and "Risk / Return" (period return vs
  // period 1σ volatility, with QQQ dashed horizontal line and diagonal iso-σ rays). In both views the first 5 shown themes are
  // coloured and named in the legend, with the same colour on the tile's edge; hovering highlights both, clicking opens the theme.
  let chartView = 'Lines';
  const leadersChart = (tiles, shownRows, redraw) => {
    const box = el('div', null, 'trend-chart leaders-chart');
    const pts = riskReturnPoints(shownRows, period, dataAsOf);
    const hasScatter = pts.length > 0;
    const view = hasScatter ? chartView : 'Lines';
    const colors = LINE_COLORS;
    const tileByTheme = new Map(tiles.map(t => [t.dataset.theme, t]));
    const [, periodLabel] = TREND_PERIODS.find(p => p[0] === period);

    const makeHead = heading => {
      const head = el('div', null, 'leaders-chart-head');
      head.append(el('h3', heading));
      if (hasScatter) {
        const toggle = el('div', null, 'periods');
        for (const name of ['Lines', 'Risk / Return']) {
          const btn = Object.assign(el('button', name), { type: 'button' });
          btn.setAttribute('aria-pressed', String(name === view));
          btn.addEventListener('click', () => { chartView = name; redraw(); });
          toggle.append(btn);
        }
        head.append(toggle);
      }
      return head;
    };

    if (view === 'Risk / Return') {
      const named = pts.slice(0, colors.length), others = pts.length - named.length;
      named.forEach((p, i) => {
        const t = tileByTheme.get(p.theme);
        if (t) t.style.borderLeft = `4px solid ${colors[i]}`;
      });
      const benchY = benchmarkTrend?.[period] != null ? benchmarkTrend[period] * 100 : null;
      const benchM = benchmarkTrend ? matchedVol(benchmarkTrend, period, dataAsOf) : { vol: null, days: null };
      const benchX = benchM.vol > 0 && benchM.days > 0 ? benchM.vol * Math.sqrt(benchM.days / 365.25) * 100 : null;
      const W = Math.max(640, Math.round((document.getElementById('trend-body')?.clientWidth || 720) - 36)), H = 310, L = 48, R = 84, T = 20, B = 34;
      const maxX = Math.max(...pts.map(p => p.x), benchX ?? 0, 1) * 1.12;
      const ys = [...pts.map(p => p.y), 0, ...(benchY != null ? [benchY] : [])];
      const minY = Math.min(...ys), maxY = Math.max(...ys), padY = Math.max((maxY - minY) * 0.14, 1);
      const y0 = minY - padY, y1 = maxY + padY;
      const px = x => L + (x / maxX) * (W - L - R);
      const py = y => T + ((y1 - y) / (y1 - y0)) * (H - T - B);
      const grid = [];
      for (let i = 0; i <= 4; i++) {
        const yv = y0 + (i / 4) * (y1 - y0), yy = py(yv).toFixed(1);
        grid.push(`<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/>`);
        grid.push(`<text x="${L - 6}" y="${yy}" text-anchor="end" dominant-baseline="middle">${yv > 0 ? '+' : ''}${yv.toFixed(0)}%</text>`);
      }
      for (let i = 0; i <= 4; i++) {
        const xv = (i / 4) * maxX, xx = px(xv).toFixed(1);
        grid.push(`<line class="grid" x1="${xx}" x2="${xx}" y1="${T}" y2="${H - B}"/>`);
        grid.push(`<text x="${xx}" y="${H - B + 14}" text-anchor="middle">${xv.toFixed(0)}%</text>`);
      }
      grid.push(`<line x1="${L}" x2="${W - R}" y1="${py(0).toFixed(1)}" y2="${py(0).toFixed(1)}" stroke="var(--color-rule-strong)" stroke-width="1"/>`);
      const rays = [], isoLabels = [];
      const benchPy = benchY == null ? null : py(benchY);
      for (const k of [-1, -0.5, 0.5, 1, 1.5, 2]) {
        const yLim = k > 0 ? y1 : y0;
        const xEnd = Math.min(maxX, yLim / k);
        if (!(xEnd > 0.05 * maxX)) continue;
        const yEnd = k * xEnd;
        if (yEnd < y0 || yEnd > y1) continue;
        const x2 = px(xEnd).toFixed(1), y2 = py(yEnd).toFixed(1);
        rays.push(`<line class="iso" x1="${px(0).toFixed(1)}" y1="${py(0).toFixed(1)}" x2="${x2}" y2="${y2}"/>`);
        const lbl = `${k > 0 ? '+' : ''}${k}σ`;
        const atRight = xEnd >= maxX * 0.98;
        const lx = atRight ? px(xEnd) + 4 : px(xEnd);
        const ly = atRight ? py(yEnd) : (k > 0 ? T - 6 : H - B - 4);
        const tooClose = (atRight && benchPy != null && Math.abs(ly - benchPy) < 13)
          || isoLabels.some(o => Math.abs(o.lx - lx) < 28 && Math.abs(o.ly - ly) < 13);
        if (!tooClose) {
          isoLabels.push({ lx, ly });
          rays.push(`<text class="iso-label" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${atRight ? 'start' : 'middle'}" dominant-baseline="middle">${lbl}</text>`);
        }
      }
      const benchSvg = benchY == null ? '' : `<line class="base" x1="${L}" x2="${W - R}" y1="${benchPy.toFixed(1)}" y2="${benchPy.toFixed(1)}" stroke="${BENCHMARK_COLOR}" stroke-width="1.5"/>`
        + `<text x="${W - R + 4}" y="${benchPy.toFixed(1)}" dominant-baseline="middle" fill="${BENCHMARK_COLOR}">${esc(benchmark)} ${points(benchY)}%</text>`
        + (benchX != null ? `<rect x="${(px(benchX) - 4).toFixed(1)}" y="${(benchPy - 4).toFixed(1)}" width="8" height="8" transform="rotate(45 ${px(benchX).toFixed(1)} ${benchPy.toFixed(1)})" fill="#fff" stroke="${BENCHMARK_COLOR}" stroke-width="1.5"><title>${esc(benchmark)}: ${points(benchY)}% (${points(benchY / benchX)}σ, ${Math.round(benchM.vol * 100)}% vol)</title></rect>` : '');
      const dots = [
        ...pts.slice(colors.length).map(p => ({ ...p, color: OTHER_COLOR, r: 4.5, named: false })),
        ...named.map((p, i) => ({ ...p, color: colors[i], r: 6, named: true })).reverse(),
      ];
      const allCoords = pts.map(p => ({ x: px(p.x), y: py(p.y) }));
      const labelSpecs = named.map((p, i) => {
        const text = short(p.theme), x = px(p.x), y = py(p.y), w = text.length * 7 + 8;
        const canLeft = x - 10 - w >= L + 2, canRight = x + 10 + w <= W - R - 2;
        const hits = (x0, x1) => allCoords.filter(c => c.x >= x0 - 6 && c.x <= x1 + 6 && Math.abs(c.y - y) < 16).length;
        const rightHits = hits(x + 10, x + 10 + w), leftHits = hits(x - 10 - w, x - 10);
        const left = !canRight || (canLeft && leftHits < rightHits);
        const lx = left ? x - 10 : x + 10;
        return { theme: p.theme, text, color: colors[i], x, y, lx, anchor: left ? 'end' : 'start', x0: left ? lx - w : lx, x1: left ? lx : lx + w };
      });
      const placedLabels = placeScatterLabels(labelSpecs, T + 8, H - B - 8, 16);
      const dotSvg = dots.map(p => {
        const cx = px(p.x).toFixed(1), cy = py(p.y).toFixed(1);
        const title = `${p.theme}: ${points(p.y)}% (${points(p.z)}σ) · ${periodLabel} 1σ ±${p.x.toFixed(1)}% (${Math.round(p.vol)}% ann. vol)`;
        return `<circle class="dot" data-theme="${esc(p.theme)}" cx="${cx}" cy="${cy}" r="${p.r}" fill="${p.color}" fill-opacity="${p.named ? 0.95 : 0.7}"><title>${esc(title)}</title></circle>`;
      }).join('');
      const labelSvg = placedLabels.map(lbl => {
        const leader = Math.abs(lbl.ly - lbl.y) > 4
          ? `<line x1="${lbl.x.toFixed(1)}" y1="${lbl.y.toFixed(1)}" x2="${(lbl.lx + (lbl.anchor === 'end' ? 2 : -2)).toFixed(1)}" y2="${lbl.ly.toFixed(1)}" stroke="${lbl.color}" stroke-opacity="0.5" stroke-width="1"/>`
          : '';
        return `${leader}<text class="dot-label" x="${lbl.lx.toFixed(1)}" y="${lbl.ly.toFixed(1)}" text-anchor="${lbl.anchor}" dominant-baseline="middle" fill="${lbl.color}">${esc(lbl.text)}</text>`;
      }).join('');
      const summary = `${periodLabel} return (%) vs ${periodLabel} volatility (1σ, %) for ${pts.length} theme${pts.length === 1 ? '' : 's'}, with diagonal σ lines${benchY != null ? ` and ${benchmark} at ${points(benchY)}%` : ''}.`;
      const legend = named.map((p, i) => `<li><i class="swatch-dot" style="background:${colors[i]}"></i>${esc(p.theme)}</li>`).join('')
        + (benchY != null ? `<li><i style="border-top:2px dashed ${BENCHMARK_COLOR};height:0"></i>${esc(benchmark)}</li>` : '')
        + (others ? `<li><i class="swatch-dot" style="background:${OTHER_COLOR}"></i>${others} other${others === 1 ? '' : 's'}</li>` : '');
      box.innerHTML = `<ul class="legend">${legend}</ul><svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(summary)}">${grid.join('')}${rays.join('')}${benchSvg}${dotSvg}${labelSvg}`
        + `<text class="axis-label" x="${((L + W - R) / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">${esc(periodLabel)} volatility (1σ, %)</text></svg>`;
      box.prepend(makeHead(`${periodLabel} return vs volatility`));
      const svg = box.querySelector('svg');
      svg.querySelectorAll('text[fill]').forEach(t => { t.style.fill = t.getAttribute('fill'); });
      for (const p of pts) {
        const t = tileByTheme.get(p.theme);
        const dot = [...svg.querySelectorAll('circle.dot')].find(c => c.dataset.theme === p.theme);
        if (!t || !dot) continue;
        const hot = on => () => [svg, dot, t].forEach(n => n.classList.toggle('hot', on));
        for (const node of [t, dot]) {
          node.addEventListener('mouseenter', hot(true));
          node.addEventListener('mouseleave', hot(false));
        }
        dot.addEventListener('click', () => t.click());
      }
      return box;
    }

    const shown = tiles.filter(t => versus?.gaps[t.dataset.theme]?.[period]);
    if (!shown.length) return box;
    const dates = versus.dates[period];
    const series = shown.map((t, i) => ({ ticker: t.dataset.theme, short: short(t.dataset.theme), dates, values: versus.gaps[t.dataset.theme][period].map(g => g * 100), color: colors[i] ?? OTHER_COLOR }));
    const named = series.slice(0, colors.length), others = series.length - named.length;
    named.forEach((s, i) => { shown[i].style.borderLeft = `4px solid ${s.color}`; });
    const zero = { ticker: benchmark, dates: [dates[0], dates.at(-1)], values: [0, 0], color: BENCHMARK_COLOR, dash: true };
    const summary = `Gap to ${benchmark} in points since the period began, for ${series.length} theme${series.length === 1 ? '' : 's'}.`;
    const legend = named.map(s => `<li><i style="background:${s.color}"></i>${esc(s.ticker)}</li>`).join('')
      + `<li><i style="border-top:2px dashed ${zero.color};height:0"></i>${esc(benchmark)}</li>`
      + (others ? `<li><i style="background:${OTHER_COLOR}"></i>${others} other${others === 1 ? '' : 's'}</li>` : '');
    const W = Math.max(640, Math.round((document.getElementById('trend-body')?.clientWidth || 720) - 36));
    box.innerHTML = `<ul class="legend">${legend}</ul>${chartSvg([...series.slice(colors.length), zero, ...named.reverse()], null, summary,
      Math.max(56, ...named.map(s => 14 + 7 * s.short.length)), W)}`;
    box.prepend(makeHead(`Gap to ${benchmark}, in points`));
    const svg = box.querySelector('svg');
    svg.querySelectorAll('text[fill]').forEach(t => { t.style.fill = t.getAttribute('fill'); });  // line-end names in the line's colour
    for (const t of shown) {
      const line = [...svg.querySelectorAll('polyline')].find(p => p.dataset.ticker === t.dataset.theme);
      const hit = line.cloneNode();  // wide and invisible, since a thin line is hard to hit
      hit.setAttribute('class', 'hit');
      hit.append(document.createElementNS(svg.namespaceURI, 'title'));
      hit.firstChild.textContent = t.dataset.theme;
      svg.append(hit);
      const hot = on => () => [svg, line, t].forEach(n => n.classList.toggle('hot', on));
      for (const node of [t, hit]) {
        node.addEventListener('mouseenter', hot(true));
        node.addEventListener('mouseleave', hot(false));
      }
      hit.addEventListener('click', () => t.click());
    }
    return box;
  };

  // One list of every theme, ranked by the chosen period's return. Above it, a grid counts the themes in each direction
  // (1M vs 3M, the BUCKETS); clicking a cell shows only those themes, clicking it again shows all. The vs-benchmark row
  // filters the same way. Ranks stay those of the full list. "Most improved" re-orders by the week's change in the period's return.
  let versusFilter = 'Beating', directionFilter = null, referenceFilter = null, order = 'Best';
  let selected = null;  // the open tile's name, kept while a filter hides the tile
  // `rows`: what the list would show without the direction filter, so each count is what a click shows. `pick` gets the new filter.
  const directionGrid = (rows, selected, pick) => {
    const grid = el('div', null, 'quadrant');
    grid.append(el('span'), el('span', '3M up', 'axis'), el('span', '3M down', 'axis'));
    BUCKETS.forEach(([name, why], i) => {
      if (i % 2 === 0) grid.append(el('span', ['1M up', '1M down', '1M flat'][i / 2], 'axis'));
      const count = rows.filter(r => r.bucket === name).length;
      const cell = tip(Object.assign(el('button', null, `quad bucket-${name.toLowerCase()}`), { type: 'button' }), why, `${name}: `);
      cell.append(el('b', count), el('span', name));
      cell.setAttribute('aria-pressed', String(selected === name));
      cell.addEventListener('click', () => pick(selected === name ? null : name));
      grid.append(cell);
    });
    return grid;
  };
  const renderLeaders = (rows, reference, box = el('section', null, 'bucket bucket-leaders')) => {
    // Redrawing replaces every button, so give the focus back to the one that had it (keyboard use). Their order doesn't change.
    const controls = () => [...box.querySelectorAll('.quad, .periods button')];
    const redraw = () => {
      const at = controls().indexOf(document.activeElement);
      renderLeaders(rows, reference, box);
      controls()[at]?.focus({ preventScroll: true });
    };
    redrawLeaders = redraw;
    const [, label, cap] = TREND_PERIODS.find(p => p[0] === period);
    const { ranked, up } = leaders(rows, period);
    const buttons = el('div', null, 'periods');
    for (const [key, text] of TREND_PERIODS) {
      const button = el('button', text);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(key === period));
      button.addEventListener('click', () => { period = key; redraw(); redrawChart?.(); redrawHoldings?.(); });
      buttons.append(button);
    }
    const hasSigma = ranked.some(r => sigma(r.trend, period, dataAsOf) != null);
    const hasImproved = ranked.some(r => improvement(r.trend, period) != null);
    const sortModes = ['Best', ...(hasSigma ? ['Risk-adj (σ)'] : []), ...(hasImproved ? ['Most improved'] : [])];
    if (!sortModes.includes(order)) order = 'Best';
    if (sortModes.length > 1) {
      buttons.append(tip(el('span', 'Sort', 'note'), 'Best: raw return. Risk-adj (σ): return divided by matched volatility, so wild themes don\'t crowd out steadier ones. Most improved: biggest gain in this return over the last week.'));
      for (const name of sortModes) {
        const button = Object.assign(el('button', name), { type: 'button' });
        button.setAttribute('aria-pressed', String(name === order));
        button.addEventListener('click', () => {
          order = name;
          if (name === 'Best') chartView = 'Lines';
          else if (name === 'Risk-adj (σ)') chartView = 'Risk / Return';
          redraw();
        });
        buttons.append(button);
      }
    }
    const list = el('div', null, 'tiles');
    const groups = new Map(ranked.map(r => [r, versusGroup(versus?.gaps[r.theme]?.[period])]));
    const hasGroups = [...groups.values()].some(Boolean);
    // Each filter's counts are over the themes the other filter lets through, so a count matches what its click shows.
    const passVersus = r => !versusFilter || !hasGroups || groups.get(r)?.name === versusFilter;
    const passDirection = r => !directionFilter || r.bucket === directionFilter;
    const bySigma = order === 'Risk-adj (σ)';
    const shown = order === 'Best' ? ranked
      : bySigma ? [...ranked].sort((a, b) => (sigma(b.trend, period, dataAsOf) ?? -Infinity) - (sigma(a.trend, period, dataAsOf) ?? -Infinity))
      : [...ranked].sort((a, b) => (improvement(b.trend, period) ?? -Infinity) - (improvement(a.trend, period) ?? -Infinity));
    const visible = shown.filter(r => passVersus(r) && passDirection(r));
    for (const r of visible) {
      const group = groups.get(r);
      const split = fundSplit(r.members, benchmarkTrend, period);
      const rank = shown.indexOf(r) + 1;
      const node = tile(`${rank}. ${r.theme}`, r.trend, split?.split ? `◐ ${split.ahead}/${split.total}` : null, () => renderDetail(r.theme, r.all, r.members.length, r.trend), period, cap, bySigma);
      if (split?.split) node.querySelector('.tag').title = splitText(split);
      if (group) node.title = `${group.name}: ${versusText(group)}. ${node.title}`;
      if (r.bucket) node.querySelector('.line').prepend(Object.assign(el('i', null, `dir bucket-${r.bucket.toLowerCase()}`), { title: r.bucket }));
      list.append(node);
    }
    if (!list.children.length) list.append(el('p', 'None right now.', 'why'));
    const filter = el('div', null, 'periods');
    if (hasGroups) {
      filter.append(tip(el('span', `vs ${benchmark}`, 'note'), 'Compared every day, not just at the end'));
      for (const name of [null, ...VERSUS_GROUPS.map(g => g[0])]) {
        const pool = ranked.filter(passDirection);
        const count = name ? pool.filter(r => groups.get(r)?.name === name).length : pool.length;
        const button = tip(Object.assign(el('button', `${name ?? 'All'} ${count}`), { type: 'button' }), name ? versusWhy(name) : 'Every theme');
        button.setAttribute('aria-pressed', String(name === versusFilter));
        button.addEventListener('click', () => { versusFilter = name; redraw(); });
        filter.append(button);
      }
    }
    const tooNew = ranked.filter(r => !r.bucket).length;
    const head = el('div', null, 'leaders-head');
    const title = el('div');
    title.append(el('h3', `${up} of ${ranked.length} themes up over ${label}`),
      el('p', `Many up at once = a broad rise; few = only some lead. Grid: themes by direction, click to filter.${tooNew ? ` ${tooNew} too new.` : ''}`, 'why'));
    head.append(title, directionGrid(ranked.filter(passVersus), directionFilter, name => { directionFilter = name; redraw(); }));
    box.replaceChildren(head, buttons, filter, list, leadersChart([...list.querySelectorAll('.tile')], visible, redraw));
    if (reference.length) {
      const strip = el('section', null, 'bucket bucket-reference');
      const sectors = reference.map(r => ({ ...r, bucket: bucket(r.trend) }));
      const stripHead = el('div', null, 'leaders-head'), stripTitle = el('div');
      stripTitle.append(el('h3', 'Defensive sectors (reference)'),
        el('p', 'Sectors investors often favour when growth themes fall. Same 1M number and colour; the tag is its direction. Grid: sectors by direction, click to filter. Not scored.', 'why'));
      stripHead.append(stripTitle, directionGrid(sectors, referenceFilter, name => { referenceFilter = name; redraw(); }));
      const refs = el('div', null, 'tiles');
      const shownSectors = sectors.filter(r => !referenceFilter || r.bucket === referenceFilter);
      for (const r of shownSectors) {
        refs.append(tile(`${r.ticker} ${r.label}`, r.trend, r.bucket ?? 'Too new', () => renderReference(reference, r.ticker)));
      }
      if (!shownSectors.length) refs.append(el('p', 'None right now.', 'why'));
      // Over the list's period: each listed sector's gap to the benchmark (flat at zero), so a rise against growth shows at once.
      const chart = el('div', null, 'trend-chart');
      strip.append(stripHead, refs, chart);
      box.append(strip);
      // Each sector keeps its colour when the grid filters the others out.
      if (shownSectors.length) renderChart(chart, shownSectors.map(r => r.ticker), benchmark, 'Defensive sectors', null, false, shownSectors.map(r => LINE_COLORS[sectors.indexOf(r)]));
    }
    box.querySelectorAll('.tile').forEach(t => t.setAttribute('aria-pressed', String(t.dataset.theme === selected)));
    return box;
  };

  const render = (allFunds, themes, reference) => {
    const rows = themes
      .map(theme => {
        const all = allFunds.filter(f => f.theme === theme);
        const members = all.filter(f => f.status === 'Eligible');
        const trend = themeTrend(members);
        return { theme, all, members, trend, bucket: bucket(trend) };
      })
      .filter(r => r.members.length)
      .sort((a, b) => b.trend['1m'] - a.trend['1m']);

    document.getElementById('trend-body').replaceChildren(renderLeaders(rows, reference));
    let resizeTimer = null;
    addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => redrawLeaders?.(), 120);
    });

    // Called from the Charts tab: switch to this tab with the fund's theme open and the fund selected. Back returns to the chart.
    // Runs after tabs.js has shown the tab, since that scrolls to the top.
    showInMomentum = (theme, ticker) => {
      addEventListener('hashchange', () => {
        const r = rows.find(r => r.theme === theme);
        selected = theme;
        document.querySelectorAll('#trend-body .tile').forEach(t => t.setAttribute('aria-pressed', String(t.dataset.theme === theme)));
        renderDetail(theme, r.all, r.members.length, r.trend, ticker);
        const detail = document.getElementById('trend-detail');
        if (detail.getBoundingClientRect().top > innerHeight) detail.scrollIntoView({ block: 'start' });
      }, { once: true });
      location.hash = '#trend';
    };
  };

  Promise.all([fetch('data/screen.json').then(r => r.json()),
    fetch('data/versus.json').then(r => (r.ok ? r.json() : null)).catch(() => null)]).then(([data, gaps]) => {
    versus = gaps;
    benchmark = data.benchmark ?? null;
    benchmarkTrend = data.benchmark_trend ?? null;
    dataAsOf = data.data_as_of ?? null;
    render(data.funds, data.themes.map(t => t.theme), data.reference ?? []);
  }).catch(error => {
    document.getElementById('trend-body').textContent = `Cannot load trend: ${error.message}`;
  });
}
