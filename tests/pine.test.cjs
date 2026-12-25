const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const { scriptName, versionProblem, hiddenPlots, keptDrawings, plotPoints } = require('../site/pine.js');
const { rsi } = require('../site/indicators.js');

// The worker as the browser loads it, with a fake importScripts and postMessage.
const out = [];
const worker = vm.createContext({ postMessage: m => out.push(m), Date, Math, importScripts: file => vm.runInContext(fs.readFileSync(`site/${file}`, 'utf8'), worker) });
vm.runInContext(fs.readFileSync('site/pine-worker.js', 'utf8'), worker);
const candles = Array.from({ length: 600 }, (_, i) => {
  const close = 100 + 10 * Math.sin(i / 5) + i / 10;
  return [new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), close - 1, close + 2, close - 2, close, 1000];
});
const run = code => { worker.onmessage({ data: { code, candles, week: false } }); return out.pop(); };

test('a Pine script runs in the worker and agrees with our own RSI', () => {
  const { viz } = run('//@version=6\nindicator("My RSI")\nplot(ta.rsi(close, 14), "RSI")\nhline(70)');
  assert.equal(viz.overlay, false);
  // Resin starts RSI's average one candle early, so the first few hundred values differ slightly.
  assert.ok(Math.abs(viz.plots[0].values.at(-1) - rsi(candles.map(c => c[4])).at(-1)) < 1e-9);
  assert.equal(viz.hlines[0].price, 70);
});

test('errors come back as text, not as a crash', () => {
  assert.match(run('//@version=6\nindicator("x")\nplot(nonsense(close))').error, /nonsense/);
  assert.match(run('//@version=6\nindicator("x")\nruntime.error("stop here")').error, /stop here/);
  assert.match(versionProblem('//@version=4\nstudy("x")'), /v4/);
  assert.match(versionProblem('study("x")'), /v1/);
  assert.equal(versionProblem('//@version=5\nindicator("x")'), null);
});

test('deleted drawings go, and only the last 50 stay unless the script asks for more', () => {
  const script = head => `//@version=6\nindicator("L", overlay=true${head})\nvar label l = na\nlabel.delete(l)\nl := label.new(bar_index, high, "x")\nline.new(bar_index, low, bar_index, high)`;
  const kept = head => { const code = script(head), found = keptDrawings(run(code).viz.drawings, code); return ['label', 'line'].map(k => found.filter(d => d.kind === k).length); };
  assert.deepEqual(kept(''), [1, 50]);
  assert.deepEqual(kept(', max_lines_count=100'), [1, 100]);
});

test('plot points: gaps, offsets and per-candle colours', () => {
  const times = ['a', 'b', 'c', 'd'], plot = { style: 'line', offset: 0, colors: null, values: [1, NaN, 3, 4] };
  assert.deepEqual(plotPoints(plot, times).map(p => p.time), ['a', 'c', 'd']);
  assert.equal(plotPoints(plot, times)[0].color, undefined);
  assert.equal(plotPoints({ ...plot, style: 'linebr' }, times)[0].color, 'rgba(0,0,0,0)');
  assert.deepEqual(plotPoints({ ...plot, offset: 2 }, times).map(p => p.time), ['c']);
  assert.deepEqual(plotPoints({ ...plot, colors: ['#111111', null, null, '#222222'] }, times).map(p => p.color), ['#111111', 'rgba(0,0,0,0)', '#222222']);
});

test('script names and hidden plots are read from the code', () => {
  assert.equal(scriptName('//@version=6\nindicator(title = "Trend\'s end", overlay=true)'), "Trend's end");
  assert.equal(scriptName('plot(close)'), 'Untitled script');
  assert.deepEqual([...hiddenPlots('a = plot(close, "Body", display = display.none)\nplot(open, "Shown")')], ['Body']);
});

test('Supertrend and Keltner match TradingView, where Resin itself does not', () => {
  const rising = candles.map((c, i) => [c[0], 99 + i, 102 + i, 98 + i, 100 + i, 1000]);
  worker.onmessage({ data: { candles: rising, week: false, code: '//@version=6\nindicator("x")\n[line, dir] = ta.supertrend(3, 10)\nplot(line)\nplot(dir)' } });
  const [line, dir] = out.pop().viz.plots.map(p => p.values.at(-1));
  assert.equal(dir, -1);  // -1 = uptrend, line below the price
  assert.ok(line < rising.at(-1)[4]);
  const { viz } = run('//@version=6\nindicator("x")\n[m, u, l] = ta.kc(close, 20, 1.5)\nplot(u)\nplot(ta.ema(close, 20) + 1.5 * ta.ema(ta.tr, 20))\nplot(ta.kcw(close, 20, 1.5))\nplot((u - l) / m * 100)');
  const at = viz.plots.map(p => p.values.at(-1));
  assert.ok(Math.abs(at[0] - at[1]) < 1e-9 && Math.abs(at[2] - at[3]) < 1e-9, at.join());
});
