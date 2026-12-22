const test = require('node:test');
const assert = require('node:assert');
const { leadingStocks, consistent, shortStock, bestOf, trendShade, themeTrend, bucket, improvement, arrowColor, versusGroup, fundSplit, leaders, rebaseYear, gapTo, chartStart } = require('../site/trend.js');

test('trend shade: green for gains, red for losses, depth capped, blank when unknown', () => {
  assert.equal(trendShade(0.05, 0.1), 'rgba(26, 140, 60, 0.30)');
  assert.equal(trendShade(-0.5, 0.1), 'rgba(200, 40, 40, 0.60)');
  assert.equal(trendShade(null, 0.1), '');
});

test('theme trend is the median of funds per period, skipping missing values', () => {
  const t = themeTrend([{ trend: { '1m': 0.1, '3m': null } }, { trend: { '1m': 0.3, '3m': 0.2 } }, { trend: { '1m': -0.5, '3m': 0.4 } }]);
  assert.equal(t['1m'], 0.1);
  assert.ok(Math.abs(t['3m'] - 0.3) < 1e-12);
  assert.equal(t['1y'], null);
});

test('bucket by 1M vs 3M sign; zero counts as up; null when too new', () => {
  assert.equal(bucket({ '1m': 0.02, '3m': 0.1 }), 'Rising');
  assert.equal(bucket({ '1m': 0.02, '3m': -0.1 }), 'Recovering');
  assert.equal(bucket({ '1m': -0.02, '3m': 0 }), 'Fading');
  assert.equal(bucket({ '1m': -0.02, '3m': -0.1 }), 'Falling');
  assert.equal(bucket({ '1m': 0.02, '3m': null }), null);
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

test('consistent: ahead in all but one of the fund\'s periods, and in 3 or more; too young counts as not ahead', () => {
  assert.equal(consistent([1, 1, -1, 1, 1], 5), true);
  assert.equal(consistent([1, 1, -1, 1, 0], 5), false);
  assert.equal(consistent([1, 1, 1, null, null], 5), false);
  assert.equal(consistent([1, 1, 1, null, null], 3), true);
  assert.equal(consistent([1, 1, null, null, null], 2), false);
});

test('shortStock drops share class, listing type and legal form, never the whole name', () => {
  for (const [name, short] of [['CEREBRAS SYSTEMS INC CLASS A', 'CEREBRAS SYSTEMS'], ['ASE TECHNOLOGY HOLDING ADR REPRESE', 'ASE TECHNOLOGY HOLDING'],
    ['Netskope, Inc. (Class A)', 'Netskope'], ['ARM HOLDINGS AMERICAN DEPOSITARY S', 'ARM HOLDINGS'], ['Thales S.A.', 'Thales'], ['ENTEGRIS INC', 'ENTEGRIS'], ['SAP SE', 'SAP'], ['Costco', 'Costco']]) {
    assert.equal(shortStock(name), short);
  }
});

test('leading 10: each fund in turn, repeats skipped, with holders and average weight over full files', () => {
  const stock = (name, ret) => ({ name, ticker: name, return: ret });
  const result = (fund, ...top) => ({ as_of: '2026-12-21', periods: { '6m': { fund, top } } });
  const row = (name, weight) => ({ name, company: `c:${name}`, weight });
  const funds = [{ ticker: 'F1' }, { ticker: 'F2' }, { ticker: 'F3', partial_holdings: [row('C', 0.2)] }, { ticker: 'NEW' }];
  const results = {
    F1: result(0.1, stock('A', 0.5), stock('B', 0.4), stock('D', 0.2)),
    F2: result(0.2, stock('A', 0.5), stock('C', 0.3)),
    F3: result(0, stock('C', 0.3)),
    NEW: { as_of: '2026-12-21', periods: {} },
  };
  const files = [{ ticker: 'F1', holdings: [row('A', 0.1), row('B', 0.1)] }, { ticker: 'F2', holdings: [row('A', 0.3), row('C', 0.1)] }];
  const { stocks, used, left } = leadingStocks(funds, results, files);
  assert.deepEqual(stocks.map(s => [s.name, s.from, s.held]), [['A', 'F1', 2], ['C', 'F2', 2], ['B', 'F1', 1]]);  // D is no longer in F1's file
  assert.ok(Math.abs(stocks[0].average - 0.2) < 1e-12 && Math.abs(stocks[1].lead - 0.1) < 1e-12);
  assert.deepEqual([used, left], [['F1', 'F2', 'F3'], ['NEW']]);
  assert.equal(leadingStocks(funds, results, files, 2).stocks.length, 2);
  assert.deepEqual(leadingStocks(funds, {}, files).stocks, []);
  const big = Array.from({ length: 30 }, (_, i) => row(`S${i}`, 0.02));  // B and D fall outside the 30 largest
  assert.deepEqual(leadingStocks(funds.slice(0, 1), results, [{ ticker: 'F1', holdings: [row('A', 0.1), ...big, row('B', 0.01), row('D', 0.01)] }]).stocks.map(s => s.name), ['A']);
});
