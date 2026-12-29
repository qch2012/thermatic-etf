const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { describe, tradingDaysSince, fearGreed, crisisHedge } = require('../site/status.js');

const data = (over = {}) => ({
  data_as_of: '2026-10-16', generated_at: '2026-10-16T22:48:31+00:00', funds: new Array(364).fill({}),
  failed_fetches: [], ...over,
});
const at = iso => new Date(iso + 'T12:00:00Z');

test('trading days count weekdays after the as-of date, through today', () => {
  // 2026-10-16 is a Friday.
  assert.equal(tradingDaysSince('2026-10-16', at('2026-10-16')), 0);
  assert.equal(tradingDaysSince('2026-10-16', at('2026-10-18')), 0); // Sunday
  assert.equal(tradingDaysSince('2026-10-16', at('2026-10-19')), 1);
  assert.equal(tradingDaysSince('2026-10-16', at('2026-10-20')), 2);
  assert.equal(tradingDaysSince('2026-10-16', at('2026-10-21')), 3);
});

test('status line: as-of and fund count, failed fetches only when some failed; last run in the tooltip', () => {
  const failed = [{ ticker: 'AAA', error: 'x' }, { ticker: 'BBB', error: 'y' }];
  const { line, title } = describe(data({ failed_fetches: failed }), at('2026-10-17'));
  assert.equal(line, 'Data 2026-10-16 · 364 funds · 2 failed');
  assert.equal(title, 'Last run 2026-10-16 22:48 UTC · 2 failed fetches (AAA, BBB)');
  assert.equal(describe(data(), at('2026-10-17')).line, 'Data 2026-10-16 · 364 funds');
});

test('stale banner appears only after more than 2 trading days', () => {
  assert.equal(describe(data(), at('2026-10-20')).banner, null);
  assert.match(describe(data(), at('2026-10-21')).banner, /^Stale data: .*2026-10-16.*3 trading days/);
  assert.match(describe(data({ data_as_of: null }), at('2026-10-17')).banner, /^Stale data/);
});

test('mount point is filled from data/screen.json; banner is added when stale', async () => {
  class El { constructor(t) { this.tagName = t; this.children = []; this.attributes = {}; this.dataset = {}; this.textContent = ''; }
    append(...c) { this.children.push(...c); } replaceChildren(...c) { this.children = c; } setAttribute(k, v) { this.attributes[k] = v; } }
  const mount = new El('div'), line = new El('span');
  const run = async json => {
    mount.children = [];
    line.textContent = '';
    const document = { querySelector: id => (id === '#data-line' ? line : mount), createElement: t => new El(t) };
    const fetch = async () => (json ? { ok: true, json: async () => json } : { ok: false, status: 404 });
    vm.runInNewContext(fs.readFileSync('site/status.js', 'utf8'), { document, fetch, Date: class extends Date { constructor(...a) { super(...(a.length ? a : ['2026-10-21T12:00:00Z'])); } } });
    await new Promise(resolve => setImmediate(resolve));
    return mount.children.map(c => [c.tagName, c.attributes.role, c.textContent]);
  };
  const stale = await run(data());
  assert.equal(stale.length, 1);
  assert.deepEqual(stale[0].slice(0, 2), ['p', 'alert']);
  assert.match(stale[0][2], /^Stale data/);
  assert.match(line.textContent, /^Data 2026-10-16/);
  assert.match(line.dataset.tip, /^Last run 2026-10-16/); // the site's instant tooltip, not title
  assert.equal((await run(data({ data_as_of: '2026-10-20' }))).length, 0);
  const missing = await run(null);
  assert.match(missing[0][2], /^Stale data: cannot read/);
});

test('Fear & Greed chip: red only at Extreme fear, the only reading the backtest found useful; grey otherwise', () => {
  const g = { as_of: '2026-12-21', score: 20, label: 'Extreme fear', week_ago: 30, parts: { Momentum: 13, Volatility: 9, 'Safe haven': 10, 'Junk bonds': 58 } };
  // Older files have no sigma or backwardation: score only, no bar.
  const old = fearGreed(data({ fear_greed: g }));
  assert.equal(old.text, '● Extreme fear 20');
  assert.equal(old.fill, null);
  assert.equal(old.className, 'fear-greed fg-extreme-fear');
  assert.equal(old.title, "Since 2010, QQQ rose 11% on average over the next 3 months, often after falling further first. Our own gauge, not CNN's. As of 2026-12-21.");
  assert.doesNotMatch(old.title, /Momentum/);  // no per-signal scores: too much detail
  // Any other reading: a grey "No signal" chip, so its place is always visible; an empty bar when σ is known.
  for (const label of ['Fear', 'Neutral', 'Greed', 'Extreme greed']) {
    const quiet = fearGreed(data({ fear_greed: { ...g, score: 50, label, sigma: 0.4 } }));
    assert.equal(quiet.text, `○ No signal · ${label} 50`);
    assert.equal(quiet.className, 'fear-greed fg-quiet');
    assert.equal(quiet.fill, 0);
    assert.match(quiet.title, /^No signal\. Turns red at Extreme fear/);
  }
  assert.equal(fearGreed(data({ fear_greed: { ...g, score: 50, label: 'Greed' } })).fill, null);  // older file: no bar
  assert.equal(fearGreed(data()), null);
});

test('Fear & Greed chip: depth in σ on a 1.5σ–6σ bar, and ●● when VIX is in backwardation', () => {
  const g = { as_of: '2026-12-21', score: 10, label: 'Extreme fear', week_ago: 30, parts: { Momentum: 5 }, sigma: -2.5, backwardation: false };
  const one = fearGreed(data({ fear_greed: g }));
  assert.equal(one.text, '● Extreme fear · 2.5σ');
  assert.equal(one.fill.toFixed(3), (1 / 4.5).toFixed(3));
  assert.doesNotMatch(one.title, /●●/);
  const both = fearGreed(data({ fear_greed: { ...g, sigma: -5.8, backwardation: true } }));
  assert.equal(both.text, '●● Extreme fear · 5.8σ');
  assert.equal(both.className, 'fear-greed fg-extreme-fear fg-backwardation');
  assert.match(both.title, /●● = VIX also above VIX3M/);
  assert.equal(fearGreed(data({ fear_greed: { ...g, sigma: -9 } })).fill, 1);    // past 6σ: a full bar
  assert.equal(fearGreed(data({ fear_greed: { ...g, sigma: -1.2 } })).fill, 0);  // the cap can leave it under 1.5σ
});

test('Crisis context chip: amber only when stocks, bonds and gold are all down; null for older files', () => {
  const h = { as_of: '2026-12-29', returns: { SPY: -0.035, IEF: 0.026, GLD: -0.152, DBMF: -0.009 }, all_down: false };
  const some = crisisHedge(data({ crisis_hedge: h }));
  assert.equal(some.text, 'Stocks, bonds, gold: 2 of 3 down · DBMF −1%');
  assert.equal(some.className, 'fear-greed fg-quiet');
  assert.match(some.title, /gold \(GLD\) −15%.*Context, not a signal\. As of 2026-12-29/);
  const all = crisisHedge(data({ crisis_hedge: { ...h, returns: { SPY: -0.1, IEF: -0.02, GLD: -0.001, DBMF: 0.051 }, all_down: true } }));
  assert.equal(all.text, 'Stocks, bonds, gold: all down · DBMF +5%');
  assert.equal(all.className, 'fear-greed hedge-all-down');
  assert.match(all.title, /gold \(GLD\) 0%/);  // no "−0%"
  assert.equal(crisisHedge(data()), null);
  assert.equal(crisisHedge(data({ crisis_hedge: null })), null);
});
