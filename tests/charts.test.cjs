const test = require('node:test');
const assert = require('node:assert');
const { weekly, sma, ema, rsi, macd, resolveStock } = require('../site/charts.js');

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
