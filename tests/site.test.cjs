const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('site/index.html', 'utf8');
const help = html.match(/<section id="help"[\s\S]*?<\/section>/)?.[0] ?? '';
const method = help.split('<h3>Method</h3>')[1] ?? '';
const strip = h => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('Help tab: linked from the top; Method in five short lines, each with its reason', () => {
  assert.match(html, /<nav[^>]*>[\s\S]*<a href="#help">Help<\/a>/);
  const steps = [...method.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(m => strip(m[2]));
  assert.equal(steps.length, 5);
  for (const step of steps) {
    assert.ok(step.length <= 120, `too long for one line: ${step}`);
    assert.match(step, /\bas\b|\bso\b|because|\(the point\)/, `no reason: ${step}`);
  }
});

const SPEC = fs.readFileSync('SPEC.md', 'utf8').replace(/\\/g, '');
const SECTION_5 = SPEC.split('## 5. Screening method')[1].split('## 6.')[0];
const APPENDIX = SPEC.split('## Appendix: section 5 rules')[1] ?? '';

test('Method panel and SPEC appendix state the SPEC section 5 numbers; every appendix rule has its reason', () => {
  // Literals from SPEC 5.2 to 5.6, typed here rather than parsed, so a wording change is caught.
  const onPage = ['$70M', '$25M', '$0.5M', '3 years', '40%', '20%'];
  for (const needle of [...onPage, '63 trading days', '0.5 years', '365.25', '252',
    'No price data', 'No net-asset data', 'Under $70M (established minimum)', 'Under $25M (emerging minimum)', 'Under $0.5M avg daily $ volume', 'Top 3']) {
    assert.ok(SECTION_5.includes(needle), `SPEC section 5 has no "${needle}" (fix the test)`);
    assert.ok(APPENDIX.includes(needle), `SPEC appendix is missing "${needle}"`);
    if (onPage.includes(needle)) assert.ok(strip(method).includes(needle), `Method panel is missing "${needle}"`);
  }
  const rules = APPENDIX.split('\n').filter(l => l.startsWith('- '));
  assert.ok(rules.length >= 18, `only ${rules.length} rules`);
  for (const rule of rules) assert.match(rule, / Why: \S.{20,}/, rule);
});

test('page is noindex and loads nothing from outside: no CDN, external font or tracker', () => {
  assert.match(html, /<meta name="robots" content="[^"]*noindex/);
  for (const file of ['site/index.html', 'site/style.css', 'site/app.js', 'site/stocks.js', 'site/charts.js', 'site/pine.js', 'site/pine-worker.js', 'site/indicators.js', 'site/drawings.js', 'site/perf.js']) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /(https?:)?\/\/[a-z0-9-]+\.[a-z]/i, file);  // any absolute or protocol-relative URL
  }
  assert.match(html, /<meta name="viewport" content="width=device-width/);
});

test('every form control has a text label', () => {
  const controls = [...html.matchAll(/<(?:input|select)\b[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
  assert.ok(controls.length >= 3);
  for (const id of controls) {
    const labelled = html.includes(`for="${id}"`) || [...html.matchAll(/<label\b(?![^>]*\bfor=)[^>]*>[\s\S]*?<\/label>/g)].some(m => m[0].includes(`id="${id}"`));
    assert.ok(labelled, `#${id} has no <label>`);
  }
});

test('SPEC appendix: the Gates list holds exactly the four gates; age is explained outside it', () => {
  const gates = APPENDIX.split('### ').find(part => part.startsWith('Gates')) ?? '';
  assert.equal((gates.match(/^- /gm) ?? []).length, 4);
  assert.doesNotMatch(gates, /365\.25/);
  assert.match(APPENDIX, /Age is the days between the first trade date/);
});

test('Help tab: every Momentum and Charts entry says why, and only the four tabs remain', () => {
  const [momentum, charts] = help.split('<h3>Method</h3>')[0].split('<h3>Charts</h3>');
  for (const [, , text] of charts.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)) assert.match(text, /because|\bso\b/, text);
  const entries = [...momentum.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)];
  assert.ok(entries.length >= 10);
  assert.deepEqual([...html.matchAll(/<nav[\s\S]*?<\/nav>/g)][0][0].match(/href="#(\w+)"/g), ['href="#trend"', 'href="#charts"', 'href="#perf"', 'href="#help"']);
  assert.doesNotMatch(html, /id="(screen|overlap|method|chart-panel)"/);
});

test('chartSvg draws one escaped line per series and a dashed baseline', () => {
  const ctx = { document: {}, Intl, URL };
  vm.runInNewContext(fs.readFileSync('site/app.js', 'utf8') + '\nthis.chartSvg = chartSvg;', ctx);
  const svg = ctx.chartSvg([
    { ticker: 'A<b>', dates: ['2026-01-02', '2026-02-02'], values: [100, 110], color: '#00599b' },
    { ticker: 'B', dates: ['2026-01-02', '2026-02-02'], values: [100, 95], color: '#c2570c', dash: true },
  ], 100, 'label "x"');
  assert.equal((svg.match(/<polyline/g) ?? []).length, 2);
  assert.match(svg, /aria-label="label &quot;x&quot;"/);
  assert.match(svg, /data-ticker="A&lt;b&gt;"/);
  assert.match(svg, /stroke-dasharray="6 4"/);
  assert.match(svg, /class="base"/);
});

test('the page scripts share one scope without clashing names', () => {
  const files = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  assert.ok(files.length >= 10);
  assert.doesNotThrow(() => new vm.Script(files.map(f => fs.readFileSync(`site/${f}`, 'utf8')).join('\n;')));
});
