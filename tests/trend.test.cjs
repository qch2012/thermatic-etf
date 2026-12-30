const test = require('node:test');
const assert = require('node:assert');
const { stockLines, trackRecord, allTimeRows, shortStock, bestOf, trendShade, themeTrend, matchedVol, sigma, riskReturnPoints, placeScatterLabels, bucket, improvement, arrowColor, versusGroup, fundSplit, leaders, rebaseYear, gapTo, chartStart } = require('../site/trend.js');

test('trend shade: green for gains, red for losses, depth capped, blank when unknown', () => {
  assert.equal(trendShade(0.05, 0.1), 'rgba(26, 140, 60, 0.30)');
  assert.equal(trendShade(-0.5, 0.1), 'rgba(200, 40, 40, 0.60)');
  assert.equal(trendShade(null, 0.1), '');
});

test('theme trend is the median of funds per period, skipping missing values', () => {
  const t = themeTrend([{ trend: { '1m': 0.1, '3m': null, rv63: 0.2 } }, { trend: { '1m': 0.3, '3m': 0.2, rv63: 0.4 } }, { trend: { '1m': -0.5, '3m': 0.4, rv63: 0.6 } }]);
  assert.equal(t['1m'], 0.1);
  assert.ok(Math.abs(t['3m'] - 0.3) < 1e-12);
  assert.equal(t['1y'], null);
  assert.equal(t.rv63, 0.4);
});

test('matchedVol and sigma: matched realized-vol window per period, scaled by sqrt(T)', () => {
  const tr = { '1m': 0.1, '3m': 0.15, '6m': 0.2, '1y': 0.3, ytd: 0.2, rv63: 0.2, rv126: 0.3, rv252: 0.4 };
  assert.equal(matchedVol(tr, '1m').vol, 0.2);
  assert.equal(matchedVol(tr, '3m').vol, 0.2);
  assert.equal(matchedVol(tr, '6m').vol, 0.3);
  assert.equal(matchedVol(tr, '1y').vol, 0.4);
  assert.equal(matchedVol(tr, 'ytd', '2026-03-01').vol, 0.2);
  assert.equal(matchedVol(tr, 'ytd', '2026-07-01').vol, 0.3);
  assert.equal(matchedVol(tr, 'ytd', '2026-12-01').vol, 0.4);
  assert.ok(Math.abs(sigma(tr, '1y') - (0.3 / (0.4 * Math.sqrt(365 / 365.25)))) < 1e-12);
  assert.equal(sigma({ '1m': 0.1, rv63: 0 }, '1m'), null);
  assert.equal(sigma({ '1m': null, rv63: 0.2 }, '1m'), null);
});

test('riskReturnPoints: maps shown themes to period 1σ vol (x), return (y), and z = y/x, skipping missing vol', () => {
  const rows = [
    { theme: 'Aero', trend: { '1m': 0.082, rv63: 0.283 } },
    { theme: 'New', trend: { '1m': 0.1, rv63: null } },
  ];
  const pts = riskReturnPoints(rows, '1m');
  assert.equal(pts.length, 1);
  assert.equal(pts[0].theme, 'Aero');
  assert.ok(Math.abs(pts[0].y - 8.2) < 1e-9);
  assert.ok(Math.abs(pts[0].x - 28.3 * Math.sqrt(30 / 365.25)) < 1e-9);
  assert.ok(Math.abs(pts[0].z - pts[0].y / pts[0].x) < 1e-9);
});

test('placeScatterLabels: separates overlapping labels vertically while keeping non-overlapping ones in place', () => {
  const placed = placeScatterLabels([
    { id: 'a', y: 100, x0: 50, x1: 120 },
    { id: 'b', y: 102, x0: 60, x1: 130 },
    { id: 'c', y: 102, x0: 250, x1: 310 },
  ], 20, 260, 13);
  const byId = Object.fromEntries(placed.map(p => [p.id, p]));
  assert.ok(byId.b.ly - byId.a.ly >= 13);
  assert.equal(byId.c.ly, 102);  // far enough in X, untouched
});

test('bucket by 1M vs 3M sign; flat under 0.25σ (or 2% fallback); null when too new', () => {
  assert.equal(bucket({ '1m': 0.02, '3m': 0.1 }), 'Rising');
  assert.equal(bucket({ '1m': 0.02, '3m': -0.1 }), 'Recovering');
  assert.equal(bucket({ '1m': -0.02, '3m': 0 }), 'Fading');
  assert.equal(bucket({ '1m': -0.02, '3m': -0.1 }), 'Falling');
  assert.equal(bucket({ '1m': 0.02, '3m': null }), null);
  assert.equal(bucket({ '1m': 0.25, '3m': 0.22 }), 'Rising');  // last month more than made up an earlier dip
  assert.equal(bucket({ '1m': 0.019, '3m': -0.3 }), 'Flat');  // fallback when rv63 is absent
  assert.equal(bucket({ '1m': -0.019, '3m': 0.3 }), 'Flat');
  // With rv63: 100%-vol theme's 1M 1σ is ~28.7%, so +5% (+0.17σ) is Flat; 15%-vol theme's 1M 1σ is ~4.3%, so +1.5% (+0.35σ) is Rising.
  assert.equal(bucket({ '1m': 0.05, '3m': 0.2, rv63: 1.0 }), 'Flat');
  assert.equal(bucket({ '1m': 0.015, '3m': 0.05, rv63: 0.15 }), 'Rising');
});

test('rebaseYear: starts at the last close on or before one year back, null when younger', () => {
  const dates = ['2025-01-02', '2025-11-18', '2025-11-20', '2026-06-01', '2026-11-19'];
  const line = rebaseYear(dates, [10, 50, 60, 70, 100], '2026-11-19');  // one year back = 2025-11-19
  assert.deepEqual(line, { dates: dates.slice(1), values: [100, 120, 140, 200] });
  assert.equal(rebaseYear(dates.slice(2), [60, 70, 100], '2026-11-19'), null);
});

test('chartStart: one year back, or the first date all funds share when one is younger', () => {
  assert.equal(chartStart(['2020-01-02', '2024-05-01'], '2026-11-19'), '2025-11-19');
  assert.equal(chartStart(['2020-01-02', '2026-03-10', '2026-01-05'], '2026-11-19'), '2026-03-10');
  assert.equal(chartStart(['2020-01-02'], '2026-11-19', '1m'), '2026-10-20');
  assert.equal(chartStart(['2026-11-01'], '2026-11-19', '1m'), '2026-11-01');
  assert.equal(chartStart(['2020-01-02'], '2026-11-19', 'ytd'), '2025-12-31');  // rebased at the last close of 2025
  assert.equal(chartStart(['2026-02-02'], '2026-11-19', 'ytd'), '2026-02-02');
  const dates = ['2025-01-02', '2026-03-09', '2026-03-11', '2026-11-19'];
  assert.deepEqual(rebaseYear(dates, [10, 50, 60, 100], '2026-11-19', '2026-03-10'), { dates: dates.slice(1), values: [100, 120, 200] });
});

test('leaders: best return first for the period, themes without one left out, zero counts as up', () => {
  const rows = [{ theme: 'A', trend: { '3m': -0.1 } }, { theme: 'B', trend: { '3m': 0.2 } }, { theme: 'C', trend: { '3m': null } }, { theme: 'D', trend: { '3m': 0 } }];
  const { ranked, up } = leaders(rows, '3m');
  assert.deepEqual(ranked.map(r => r.theme), ['B', 'D', 'A']);
  assert.equal(up, 2);
});

test('improvement: change in the 1M return over a week, null when unknown', () => {
  const t = themeTrend([{ trend: { '1m': -0.01, '1m_prev': -0.1, '1w': 0.02 } }]);
  assert.equal(improvement(t).toFixed(3), '0.090');
  assert.equal(t['1w'], 0.02);
  assert.equal(improvement(themeTrend([{ trend: { '1m': -0.01 } }])), null);
  assert.equal(improvement(themeTrend([{ trend: { '3m': 0.2, '3m_prev': 0.25 } }]), '3m').toFixed(3), '-0.050');
});

test('arrow colour: green better, red worse, stronger for bigger changes, capped at 10 points', () => {
  assert.equal(arrowColor(0), 'rgba(0, 120, 45, 0.40)');
  assert.equal(arrowColor(-0.05), 'rgba(190, 20, 20, 0.70)');
  assert.equal(arrowColor(0.3), 'rgba(0, 120, 45, 1.00)');
});

test('versus the benchmark: most days and the end, each by more than 1 point', () => {
  const name = gaps => versusGroup(gaps)?.name;
  assert.equal(name([0.02, 0.03, 0.05]), 'Beating');
  assert.equal(name([-0.02, -0.03, 0, 0.05]), 'Late jump');
  assert.equal(name([0.02, 0.03, 0.04, -0.01]), 'Faded');
  assert.equal(name([0.005, 0.01, 0.005]), 'Lagging');  // tracks it
  assert.equal(name([0.02, -0.02]), 'Lagging');  // half the days is not most
  assert.equal(versusGroup(undefined), null);
});

test('gapTo: minus the benchmark on each day, using its last close before a day it lacks; the benchmark itself is flat at 0', () => {
  const base = { dates: ['2026-01-01', '2026-01-02', '2026-01-05'], values: [100, 110, 90] };
  assert.deepEqual(gapTo({ dates: ['2025-12-31', '2026-01-02', '2026-01-03', '2026-01-05'], values: [100, 105, 120, 95] }, base).values, [0, -5, 10, 5]);
  assert.deepEqual(gapTo(base, base).values, [0, 0, 0]);
});

test('fundSplit: split when at least a third of the funds are on each side of the benchmark', () => {
  const funds = (...r) => r.map(v => ({ trend: { '1m': v } }));
  assert.deepEqual(fundSplit(funds(-0.037, -0.014), { '1m': -0.034 }, '1m'), { ahead: 1, total: 2, split: true });
  assert.deepEqual(fundSplit(funds(0.1, 0.1, 0.1, 0), { '1m': 0 }, '1m'), { ahead: 3, total: 4, split: false });
  assert.deepEqual(fundSplit(funds(0.1, 0.005, null, 0), { '1m': 0 }, '1m'), { ahead: 1, total: 3, split: true });  // level is not ahead; too young is left out
  assert.equal(fundSplit(funds(0.1), { '1m': 0 }, '1m'), null);
  assert.equal(fundSplit(funds(0.1, 0.2), null, '1m'), null);
});

test('compare: best value per row, ties all bold, nothing bold with fewer than 2 values', () => {
  assert.deepEqual(bestOf([3, 9, 9, null]), [1, 2]);
  assert.deepEqual(bestOf([-0.0075, -0.0035]), [1]);  // expense ratios are negated, so the cheaper one wins
  assert.deepEqual(bestOf([5, null]), []);
  assert.deepEqual(bestOf([]), []);
});

test('all time frames: five periods ahead before four, a shared stock once, against the fund where it did best', () => {
  const stock = (ticker, average, ...gaps) => ({ ticker, average, gaps });
  const results = { F1: { steady: { top: [stock('A', 0.1, 1, 1, 1, 1, 1), stock('B', 0.9, 1, 1, 1, 1, null)] } },
    F2: { steady: { top: [stock('B', 0.2, 1, 1, 1, 1, 1), stock('A', 0.5, 1, 1, 1, 1, 1), stock('C', 2, -1, 1, 1, 1, 1)] } } };
  assert.deepEqual(allTimeRows(results, ['F1', 'F2', 'NONE']).map(r => [r.ticker, r.from, r.ahead]), [['B', 'F2', 5], ['A', 'F1', 5], ['C', 'F2', 4]]);
});

test('shortStock drops share class, listing type and legal form, never the whole name', () => {
  for (const [name, short] of [['CEREBRAS SYSTEMS INC CLASS A', 'CEREBRAS SYSTEMS'], ['ASE TECHNOLOGY HOLDING ADR REPRESE', 'ASE TECHNOLOGY HOLDING'],
    ['Netskope, Inc. (Class A)', 'Netskope'], ['ARM HOLDINGS AMERICAN DEPOSITARY S', 'ARM HOLDINGS'], ['Thales S.A.', 'Thales'], ['ENTEGRIS INC', 'ENTEGRIS'], ['SAP SE', 'SAP'], ['Costco', 'Costco']]) {
    assert.equal(shortStock(name), short);
  }
});

test('track record: equal amounts, months compounded, against the median fund', () => {
  const list = (...values) => values.map(v => ({ ticker: 'X', return: v }));
  const month = (start, end, leading, common, funds) => ({ date: start, start, end, themes: { T: { leading: list(...leading), common: list(...common), funds: list(...funds) } } });
  const saved = { date: '2027-03-01', start: null, end: null, themes: { T: { leading: list(null), common: list(null), funds: list(null, null) } } };
  const r = trackRecord([month('2027-01-05', '2027-02-02', [0.1, 0.3], [0, 0.1], [0.1, 0.05, 0.2]), month('2027-02-02', '2027-03-02', [-0.1, null], [0.02], [0, 0.01]), saved], 'T');
  assert.deepEqual([r.start, r.end, r.months, r.funds], ['2027-01-05', '2027-03-02', 2, 2]);
  assert.ok(Math.abs(r.leading.total - (1.2 * 0.9 - 1)) < 1e-12 && r.leading.latest === -0.1);
  assert.deepEqual([r.leading.ahead, r.leading.beaten, r.common.ahead, r.common.beaten], [1, 0, 1, 2]);
  assert.ok(Math.abs(r.typical.total - (1.1 * 1.005 - 1)) < 1e-12);
  assert.equal(trackRecord([month('2027-01-05', '2027-02-02', [], [0.1], [0.1])], 'T').leading.total, null);  // no picks
  assert.equal(trackRecord([saved], 'T'), null);
  assert.equal(trackRecord([saved], 'Other'), null);
});

test('stock chart: % since the period start, matched by company or symbol, young and unpriced stocks named', () => {
  const file = { dates: ['2025-12-31', '2026-11-19', '2026-12-18', '2026-12-21'], stocks: [
    { company: 'a', ticker: 'AAA', closes: [50, 100, 110, 120] }, { company: 'b', ticker: '1.T', closes: [10, 20] }] };
  const top = stockLines(file, [{ company: 'a', ticker: 'AAA' }, { company: 'b', ticker: '1' }, { company: 'c', ticker: 'CCC' }], '1m');
  assert.deepEqual(top.lines.map(l => [l.ticker, l.index, l.dates[0], Math.round(l.values.at(-1))]), [['AAA', 0, '2026-11-19', 20]]);
  assert.deepEqual(top.left, ['1: too new', 'CCC: no prices']);
  assert.equal(stockLines(file, [{ ticker: 'AAA' }], 'ytd').lines[0].values.at(-1), 140);
});
