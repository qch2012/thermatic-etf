const test = require('node:test');
const assert = require('node:assert');
const { weekly, heikinAshi, resolveStock, sortWatch, barSpans } = require('../site/charts.js');
const { sma, ema, rsi, macd, atr, logChannel, momentumScore, INDICATORS } = require('../site/indicators.js');
const { isDrawing, candleOf, dateOf, distance, measureText, rangeText } = require('../site/drawings.js');

test('weekly candles: Monday to Sunday, first open, last close, extremes, summed volume; a holiday week starts later', () => {
  assert.deepEqual(weekly([
    ['2026-12-17', 9, 10, 8, 9, 1], ['2026-12-18', 9, 12, 9, 11, 2],  // Thursday, Friday
    ['2026-12-22', 11, 13, 10, 12, 3], ['2026-12-23', 12, 12, 7, 8, 4],  // Tuesday: Monday was closed
  ]), [['2026-12-17', 9, 12, 8, 11, 3], ['2026-12-22', 11, 13, 7, 8, 7]]);
  assert.deepEqual(weekly([]), []);
});

test('averages are empty until they have enough values', () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  assert.deepEqual(ema([null, 1, 3, 5], 2), [null, null, 2, 4]);
  assert.deepEqual(ema([1], 2), [null]);
});

test('RSI matches the published 14-day example (Wilder smoothing), and is 100 with no losses, 50 when flat', () => {
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03];
  const out = rsi(closes);
  assert.equal(out[13], null);
  assert.ok(Math.abs(out[14] - 70.5) < 0.1, out[14]);
  assert.ok(Math.abs(out[15] - 66.3) < 0.1, out[15]);
  assert.equal(rsi(Array.from({ length: 20 }, (_, i) => i + 1)).at(-1), 100);
  assert.equal(rsi(Array(20).fill(5)).at(-1), 50);
});

test('MACD: a steady climb settles at 7 times the daily step, with no gap to its signal', () => {
  const { line, signal, bars } = macd(Array.from({ length: 80 }, (_, i) => i));
  assert.equal(line.findIndex(v => v != null), 25);
  assert.equal(signal.findIndex(v => v != null), 33);
  assert.ok(Math.abs(line.at(-1) - 7) < 1e-9 && Math.abs(bars.at(-1)) < 1e-9);
});

test('an address finds a stock by Yahoo symbol or company key; one without a price keeps its name', () => {
  const charts = [{ company: 'c1', symbol: 'GOOG', name: 'Alphabet' }, { company: 'c2', symbol: 'GOOG', name: 'Alphabet C' }];
  const stocks = [{ company: 'c3', names: ['Private Co'] }];
  assert.deepEqual(resolveStock('GOOG', charts, stocks), { symbol: 'GOOG', name: 'Alphabet', companies: ['c1', 'c2'] });
  assert.equal(resolveStock('c2', charts, stocks).symbol, 'GOOG');
  assert.deepEqual(resolveStock('c3', charts, stocks), { symbol: null, name: 'Private Co', companies: ['c3'] });
  assert.equal(resolveStock('nope', charts, stocks), null);
});

const walk = (n, step = i => Math.sin(i / 7) + 0.1) => {
  let close = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = close; close += step(i);
    return [new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10), open, Math.max(open, close) + 1, Math.min(open, close) - 1, close, 1000 + 300 * Math.sin(i / 3)];
  });
};

test('ATR of candles 2 apart is 2; a log channel follows steady growth exactly', () => {
  assert.equal(atr(Array.from({ length: 30 }, () => ['', 10, 11, 9, 10, 1]), 14).at(-1), 2);
  const closes = Array.from({ length: 50 }, (_, i) => 100 * 1.01 ** i), [middle, upper] = logChannel(closes, 20, 2);
  assert.equal(middle[29], null);
  assert.ok(Math.abs(middle[49] - closes[49]) < 1e-6 && Math.abs(upper[49] - closes[49]) < 1e-3);
});

test('Momentum Score: 13 weights sum to 100; a steady climb passes the trend checks; a short history says why', () => {
  const up = walk(400, () => 1), flat = walk(400, () => 0), { scores, last } = momentumScore(up, flat);
  assert.equal(last.reduce((sum, r) => sum + r[1], 0), 100);
  assert.equal(scores[251], null);
  assert.equal(scores.at(-1), last.filter(r => r[2]).reduce((sum, r) => sum + r[1], 0));
  assert.ok(last.slice(0, 8).every(r => r[2]), JSON.stringify(last));
  assert.throws(() => momentumScore(up.slice(0, 252), flat), /needs 253 candles/);
  assert.throws(() => momentumScore(up, undefined), /SPY/);
});

// All built-in indicators, loaded in one place like in the browser.
const fs = require('node:fs'), vm = require('node:vm');
const page = vm.createContext({});
for (const f of ['indicators', 'vendor/volume-divergence', 'vendor/support-resistance', 'vendor/market-memory-average']) vm.runInContext(fs.readFileSync(`site/${f}.js`, 'utf8'), page);
const all = vm.runInContext('INDICATORS', page);

test('every indicator draws, on long and on short histories, one value per candle', () => {
  assert.equal(all.length, 11);
  assert.equal(new Set(all.map(d => d.id)).size, 11);
  for (const d of all) {
    const params = Object.fromEntries(Object.entries(d.params).map(([k, p]) => [k, p[1]]));
    for (const n of [600, 5]) {
      if (d.id === 'momentum' && n === 5) continue;
      const viz = d.draw(walk(n), params, { color: '#000000', week: false, benchmark: walk(n) });
      for (const p of viz.plots) assert.equal(p.values.length, n, d.id);
      for (const s of viz.shapes) assert.equal(s.condition.length, n, d.id);
      assert.ok(viz.plots.flatMap(p => p.values).every(v => v == null || Number.isFinite(v)), d.id);
    }
    assert.ok(d.about.length > 40);
  }
});

test('support and resistance: a swing low holds as support until the close breaks it', () => {
  const zone = vm.runInContext('supportResistance', page), params = Object.fromEntries(Object.entries(all.find(d => d.id === 'support-resistance').params).map(([k, p]) => [k, p[1]]));
  const path = [...Array(10).fill(0).map((_, i) => 110 - i), ...Array(10).fill(0).map((_, i) => 102 + i)].map((c, i) => [`d${i}`, c, c + 0.5, c - 0.5, c, 1]);
  const held = zone(path, params);
  assert.deepEqual(Array.from(held.active, l => [l.side, l.price]), [[-1, 100.5]]);
  const after = zone([...path, ['x', 100, 100, 90, 90, 1]], params);
  assert.equal(after.active.filter(l => l.side < 0).length, 0);
  assert.equal(after.last.side, -1);
});

test('drawings: dates and candle numbers convert both ways, past the last candle too; bad saved data is refused', () => {
  const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  for (const [dates, week] of [[days, false], [['2026-12-07', '2026-12-14', '2026-12-21'], true]]) for (let i = -8; i < 30; i++) assert.equal(candleOf(dateOf(i, dates, week), dates, week), i);
  assert.equal(candleOf('2026-12-24', ['2026-12-14', '2026-12-21'], true), 1);  // a daily drawing, seen on weekly candles
  assert.equal(distance(5, 3, 0, 0, 10, 0), 3);
  assert.equal(distance(13, 4, 0, 0, 10, 0), 5);
  assert.ok(isDrawing({ kind: 'level', price: 5 }) && isDrawing({ kind: 'fib', t1: days[0], p1: 1, t2: days[1], p2: 2 }));
  assert.ok(isDrawing({ kind: 'text', t1: days[0], p1: 1, text: 'a' }) && !isDrawing({ kind: 'text', t1: days[0], p1: 1 }));
  assert.ok(![null, { kind: 'level' }, { kind: 'trend', t1: 'x', p1: 1, t2: days[1], p2: 2 }, { kind: 'other' }].some(isDrawing));
});

test('Heikin Ashi: the average of the candle, opening halfway through the one before', () => {
  assert.deepEqual(heikinAshi([['a', 10, 14, 8, 12, 1], ['b', 12, 20, 11, 19, 2]]), [['a', 11, 14, 8, 11, 1], ['b', 11, 20, 11, 15.5, 2]]);
});

test('watchlist: biggest gain first, either way round, a stock without a price last', () => {
  const rows = [{ symbol: 'B', change: -0.01 }, { symbol: 'C' }, { symbol: 'A', change: 0.02 }], order = (...by) => sortWatch(rows, ...by).map(r => r.symbol).join('');
  assert.deepEqual([order('change', true), order('change', false), order('symbol', false)], ['ABC', 'BAC', 'ABC']);
});

test('earnings bars share a zero line, below it for a loss', () => {
  assert.deepEqual(barSpans([3, -1, null]), [{ bottom: 25, height: 75 }, { bottom: 0, height: 25 }, null]);
  assert.deepEqual(barSpans([0]), [{ bottom: 0, height: 0 }]);
});

test('a measurement reads from the first point to the second', () => {
  const dates = ['2026-01-05', '2026-01-06', '2026-01-07'], format = p => p.toFixed(2);
  assert.equal(measureText({ t1: dates[0], p1: 100, t2: dates[2], p2: 125 }, dates, false, format), '+25.00%  +25.00  2 candles');
  assert.equal(measureText({ t1: dates[2], p1: 125, t2: dates[0], p2: 100 }, dates, false, format), '-20.00%  -25.00  2 candles');
});

test('a date and price range gives the move, the candles and the days', () => {
  const dates = ['2026-01-02', '2026-01-05'];
  assert.deepEqual(rangeText({ t1: dates[0], p1: 100, t2: dates[1], p2: 90 }, dates, false, p => p.toFixed(2)),
    ['-10.00 (-10.00%)', '1 candles, 3 days: 2026-01-02 to 2026-01-05']);
});
