const test = require('node:test');
const assert = require('node:assert');
const { stockIndex, etfIndex, searchStocks, commonHoldings, fundHoldings } = require('../site/stocks.js');

test('stock search: funds by weight, share classes summed, exact ticker first, cash and zero weights ignored', () => {
  const h = (company, name, ticker, weight) => ({ company, name, ticker, weight });
  const index = stockIndex([
    { ticker: 'A', holdings: [h('goog', 'Alphabet Inc Class A', 'GOOGL', 0.03), h('goog', 'Alphabet Inc Class C', 'GOOG', 0.03), h(null, 'Cash', 'GOOG', 0.5)] },
    { ticker: 'B', holdings: [h('goog', 'ALPHABET INC', 'GOOGL US', 0.05), h('mu', 'Micron Technology', 'MU', 0)] },
    { ticker: 'C', holdings: [h('a', 'Agilent', 'A', 0.01), h('goog', 'Alphabet', null, 0.01)] },
  ]);
  const [alphabet] = searchStocks(index, 'goog');
  assert.equal(alphabet.ticker, 'GOOG');
  assert.equal(alphabet.company, 'goog');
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

test('fundHoldings lists one fund\'s largest stocks with the theme average, 0 when no theme file has the stock', () => {
  const row = (company, weight) => ({ company, name: company, ticker: company, weight });
  const a = { ticker: 'A', holdings: [row('x', 0.05), row('x', 0.05), row('y', 0.2), row(null, 0.7)] };
  const b = { ticker: 'B', holdings: [row('x', 0.02)] };
  const show = rows => rows.map(s => [s.name, s.weight.toFixed(3), s.average.toFixed(3)]);
  assert.deepEqual(show(fundHoldings(a, [a, b])), [['y', '0.200', '0.100'], ['x', '0.100', '0.060']]);
  const partial = { ticker: 'P', holdings: [row('z', 0.3), row('x', 0.1)] };
  assert.deepEqual(show(fundHoldings(partial, [a, b])), [['z', '0.300', '0.000'], ['x', '0.100', '0.060']]);
});

test('ETF search: by ticker or name, screened funds, sector funds and the benchmark', () => {
  const index = etfIndex({ funds: [{ ticker: 'SMH', name: 'VanEck Semiconductor ETF' }, { ticker: 'SOXX', name: 'iShares Semiconductor ETF' }], reference: [{ ticker: 'XLU', label: 'Utilities' }], benchmark: 'QQQ' });
  assert.deepEqual(searchStocks(index, 'semiconductor').map(e => e.ticker), ['SMH', 'SOXX']);
  assert.deepEqual(['smh', 'utilities', 'qqq'].map(q => searchStocks(index, q)[0].company), ['SMH', 'XLU', 'QQQ']);
  assert.ok(searchStocks(index, 'smh')[0].etf);
});

test('ETF search: other charted ETFs come after the site\'s own, once each; charted stocks are not ETFs', () => {
  const screen = { funds: [{ ticker: 'SMH', name: 'VanEck Semiconductor ETF' }], reference: [], benchmark: 'QQQ' };
  const charts = [{ symbol: 'DBMF', name: 'iMGP DBi Managed Futures Strategy ETF', company: null, etf: true }, { symbol: 'SMH', name: 'SMH', company: null, etf: true }, { symbol: 'NVDA', name: 'Nvidia', company: 'nvidia' }];
  const index = etfIndex(screen, charts);
  assert.deepEqual(index.map(e => e.company), ['SMH', 'QQQ', 'DBMF']);
  assert.equal(searchStocks(index, 'managed futures')[0].ticker, 'DBMF');
  assert.equal(etfIndex(screen).length, 2);  // no charts yet
});
