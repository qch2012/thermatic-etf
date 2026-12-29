const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSymbols, compareLines, moveWindow, daysWindow, timeframeWindow, histogramScale, rebaseLine,
  PERF_DEFAULT_GROUPS, normalizeGroups, upsertGroup, deleteGroup, matchGroupIndex,
} = require('../site/perf.js');

test('parseSymbols: commas or spaces, upper case, no repeats', () => {
  assert.deepEqual(parseSymbols(' aapl, MSFT,,aapl 3037.tw '), ['AAPL', 'MSFT', '3037.TW']);
});

test('compareLines: all start on the same day, each at its last close on or before it', () => {
  const c = dates => dates.map(d => [d, 1, 1, 1, 1, 1]);
  const [a, b] = compareLines([c(['2026-01-02', '2026-01-05', '2026-01-07']), c(['2026-01-06', '2026-01-07'])], '2026-01-01');
  assert.deepEqual([a.map(x => x[0]), b.map(x => x[0])], [['2026-01-05', '2026-01-07'], ['2026-01-06', '2026-01-07']]);
});

test('moveWindow: ends stop at each other and the data, the middle keeps its length', () => {
  assert.deepEqual(moveWindow([10, 20], 'start', 15, 30), [19, 20]);
  assert.deepEqual(moveWindow([10, 20], 'end', 50, 30), [10, 29]);
  assert.deepEqual(moveWindow([10, 20], 'move', -50, 30), [0, 10]);
});

test('daysWindow: sets exact trading-day span anchored at right edge, shifting right if near start', () => {
  assert.deepEqual(daysWindow([50, 99], 30, 100), [69, 99]);
  assert.deepEqual(daysWindow([40, 80], 20, 100), [60, 80]);
  assert.deepEqual(daysWindow([5, 15], 30, 100), [0, 30]);
  assert.deepEqual(daysWindow([10, 20], 500, 100), [0, 99]);
  assert.deepEqual(daysWindow([10, 20], 0, 100), [19, 20]);
});

test('timeframeWindow: computes preset windows anchored at end date', () => {
  const dates = [
    '2025-01-02', '2025-06-02', '2025-10-01', '2025-12-01',
    '2025-12-31', '2026-01-02', '2026-02-02', '2026-03-02',
    '2026-04-01', '2026-05-01', '2026-06-01',
  ];
  assert.deepEqual(timeframeWindow(dates, 10, '5d'), [5, 10]);
  assert.deepEqual(timeframeWindow(dates, 10, 'ytd'), [4, 10]);
  assert.deepEqual(timeframeWindow(dates, 10, '1m'), [9, 10]);
  assert.deepEqual(timeframeWindow(dates, 10, 'max'), [0, 10]);
});

test('histogramScale: bounded strictly to [min(0, stocks), max(0, stocks)] with ticks inside', () => {
  const s = histogramScale([0.6327, 0.2384, -0.3053]);
  assert.equal(s.min, -0.3053);
  assert.equal(s.max, 0.6327);
  assert.ok(s.ticks.includes(0));
  assert.ok(s.ticks.every(t => t >= s.min && t <= s.max));
  const posOnly = histogramScale([0.05, 0.22]);
  assert.equal(posOnly.min, 0);
  assert.equal(posOnly.max, 0.22);
  const flat = histogramScale([0, 0]);
  assert.deepEqual(flat.ticks, [-0.05, 0, 0.05]);
});

test('rebaseLine: slices to [from, to] and starts every symbol at 0% on the period start date', () => {
  const high = [
    { time: '2025-12-01', value: 180 },
    { time: '2026-01-02', value: 200 },
    { time: '2026-02-02', value: 250 },
    { time: '2026-03-02', value: 300 },
  ];
  const low = [
    { time: '2025-12-01', value: 45 },
    { time: '2026-01-02', value: 50 },
    { time: '2026-02-02', value: 60 },
    { time: '2026-03-02', value: 70 },
  ];
  const rh = rebaseLine(high, '2026-01-02', '2026-02-02');
  const rl = rebaseLine(low, '2026-01-02', '2026-02-02');
  assert.deepEqual(rh, [{ time: '2026-01-02', value: 0 }, { time: '2026-02-02', value: 25 }]);
  assert.deepEqual(rl, [{ time: '2026-01-02', value: 0 }, { time: '2026-02-02', value: 20 }]);
});

test('watchlist groups: normalize, create, modify, match, and delete', () => {
  const defaults = normalizeGroups(null);
  assert.equal(defaults.length, PERF_DEFAULT_GROUPS.length);

  const created = upsertGroup(defaults, -1, 'My Tech', ' aapl, msft, aapl ');
  assert.equal(created.index, defaults.length);
  assert.deepEqual(created.groups[created.index], { name: 'My Tech', symbols: ['AAPL', 'MSFT'] });
  assert.equal(matchGroupIndex(created.groups, ['AAPL', 'MSFT']), created.index);

  const modified = upsertGroup(created.groups, created.index, 'Big Tech', 'AAPL, MSFT, NVDA');
  assert.deepEqual(modified.groups[created.index], { name: 'Big Tech', symbols: ['AAPL', 'MSFT', 'NVDA'] });

  const afterDelete = deleteGroup(modified.groups, created.index);
  assert.equal(afterDelete.length, defaults.length);
  assert.equal(matchGroupIndex(afterDelete, ['AAPL', 'MSFT', 'NVDA']), -1);
});
