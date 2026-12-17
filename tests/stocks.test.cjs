const test = require('node:test');
const assert = require('node:assert');
const { filterStocks, stockIndex, searchStocks, commonHoldings } = require('../site/stocks.js');

const fund = (ticker, theme, weight) => ({ ticker, theme, weight });
const STOCKS = [
  { name: 'Wide', direct: true, funds: [fund('A', 'T1', 0.02), fund('B', 'T2', 0.02), fund('C', 'T3', 0.02)] },
  { name: 'Narrow', direct: false, funds: [fund('A', 'T1', 0.05), fund('D', 'T3', 0.05)] },
];

test('stocks: ranked by themes, then funds; theme filter recounts and drops one-theme stocks; via-ETF filter', () => {
  assert.deepEqual(filterStocks(STOCKS, null, false).map(s => [s.name, s.themes.length]), [['Wide', 3], ['Narrow', 2]]);
  assert.deepEqual(filterStocks(STOCKS, new Set(['T1', 'T2']), false).map(s => [s.name, s.funds.length]), [['Wide', 2]]);
  assert.deepEqual(filterStocks(STOCKS, null, true).map(s => s.name), ['Narrow']);
});

test('stock search: funds by weight, share classes summed, exact ticker first, cash and zero weights ignored', () => {
  const h = (company, name, ticker, weight) => ({ company, name, ticker, weight });
  const index = stockIndex([
    { ticker: 'A', holdings: [h('goog', 'Alphabet Inc Class A', 'GOOGL', 0.03), h('goog', 'Alphabet Inc Class C', 'GOOG', 0.03), h(null, 'Cash', 'GOOG', 0.5)] },
    { ticker: 'B', holdings: [h('goog', 'ALPHABET INC', 'GOOGL US', 0.05), h('mu', 'Micron Technology', 'MU', 0)] },
    { ticker: 'C', holdings: [h('a', 'Agilent', 'A', 0.01), h('goog', 'Alphabet', null, 0.01)] },
  ]);
  const [alphabet] = searchStocks(index, 'goog');
  assert.equal(alphabet.ticker, 'GOOG');
  assert.deepEqual(alphabet.funds.map(f => f.ticker), ['A', 'B', 'C']);
  assert.ok(Math.abs(alphabet.funds[0].weight - 0.06) < 1e-12);
  assert.equal(searchStocks(index, 'a')[0].name, 'Agilent');  // exact ticker beats the wider-held name match
  assert.equal(searchStocks(index, 'class alphabet').length, 1);
  assert.deepEqual(searchStocks(index, 'MU'), []);
  assert.deepEqual(searchStocks(index, ' '), []);
});

test('commonHoldings averages over every fund, needs 2 holders, and falls back to a single fund\'s own list', () => {
  const row = (company, weight) => ({ company, name: company, ticker: company, weight });
  const a = { ticker: 'A', holdings: [row('wide', 0.06), row('solo', 0.5), row('narrow', 0.08), row(null, 0.9)] };
  const b = { ticker: 'B', holdings: [row('wide', 0.03), row('wide', 0.03), row('narrow', 0.08)] };
  const c = { ticker: 'C', holdings: [row('wide', 0.06)] };
  const got = commonHoldings([a, b, c]);
  assert.deepEqual(got.map(s => [s.name, s.held, s.weight.toFixed(4)]), [['wide', 3, '0.0600'], ['narrow', 2, '0.0533']]);
  assert.deepEqual(commonHoldings([a]).map(s => s.name), ['solo', 'narrow', 'wide']);
  assert.deepEqual(commonHoldings([]), []);
});
