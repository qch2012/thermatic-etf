// Shared helpers for the Momentum and Charts tabs (trend.js, stocks.js, charts.js): number formats, the issuer link,
// lazy price loading and the hand-written SVG line chart (no library).
const money = value => value == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 3 }).format(value);
const number = (value, digits = 2) => value == null ? '—' : value.toFixed(digits);
const percent = value => value == null ? '—' : `${(value * 100).toFixed(2)}%`;

function tickerCell(fund) {
  // Issuer page from config/issuer_links.json (via the pipeline); plain ticker when missing.
  let url;
  try { url = new URL(fund.issuer_url); } catch { return fund.ticker; }
  if (url.protocol !== 'https:') return fund.ticker;
  const link = document.createElement('a');
  link.href = url.href;
  link.textContent = fund.ticker;
  link.target = '_blank';  // the issuer page opens in a new tab, so the screen keeps its place
  link.rel = 'noopener';
  return link;
}

const OTHER_COLOR = '#7d8a96';
const prices = new Map();

function loadPrices(ticker) {
  if (!prices.has(ticker)) {
    const request = fetch(`data/prices/${encodeURIComponent(ticker)}.json`).then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    });
    request.catch(() => prices.delete(ticker));  // a failed load can be retried
    prices.set(ticker, request);
  }
  return prices.get(ticker);
}

const esc = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Round tick values: step is 1, 2 or 5 times a power of ten, at most `count` steps across the range.
function niceTicks(lo, hi, count = 4) {
  const raw = (hi - lo) / count, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * power).find(candidate => candidate >= raw);
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  return ticks;
}

const DAY = 864e5;

// `right`: room for the line labels. A series with `area` is filled down to 0, green above and red below.
function chartSvg(series, baseline, label, right = 56) {
  const W = 720, H = 300, left = 48, top = 12, bottom = 26;
  const days = series.flatMap(s => s.dates.map(d => Date.parse(d) / DAY));
  const all = series.flatMap(s => s.values).concat(baseline ?? []);
  const x0 = days.reduce((a, b) => Math.min(a, b)), x1 = days.reduce((a, b) => Math.max(a, b));
  let lo = all.reduce((a, b) => Math.min(a, b)), hi = all.reduce((a, b) => Math.max(a, b));
  const pad = (hi - lo || hi || 1) * 0.05;
  lo -= pad; hi += pad;
  const x = d => left + (d - x0) / ((x1 - x0) || 1) * (W - left - right);
  const y = v => top + (hi - v) / (hi - lo) * (H - top - bottom);
  const out = [`<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">`];
  for (const v of niceTicks(lo, hi)) {
    out.push(`<line class="grid" x1="${left}" x2="${W - right}" y1="${y(v)}" y2="${y(v)}"/><text x="${left - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`);
  }
  // x ticks: January of each year over long spans, otherwise a few month starts
  const months = [];
  for (const d = new Date(x0 * DAY); ; ) {
    d.setUTCMonth(d.getUTCMonth() + 1, 1);
    if (d.getTime() / DAY > x1) break;
    months.push(new Date(d));
  }
  const long = x1 - x0 > 400, every = Math.ceil(months.length / 5);
  months.filter((d, i) => long ? d.getUTCMonth() === 0 : i % every === 0).forEach(d => {
    const text = long ? d.getUTCFullYear() : d.toISOString().slice(0, 7);
    out.push(`<text x="${x(d.getTime() / DAY)}" y="${H - 8}" text-anchor="middle">${text}</text>`);
  });
  if (baseline != null) out.push(`<line class="base" x1="${left}" x2="${W - right}" y1="${y(baseline)}" y2="${y(baseline)}"/>`);
  for (const s of series) {
    const points = s.values.map((v, i) => `${x(Date.parse(s.dates[i]) / DAY).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    if (s.area) {
      for (const [side, clamp] of [['up', Math.max], ['down', Math.min]]) {
        const edge = s.values.map((v, i) => `${x(Date.parse(s.dates[i]) / DAY).toFixed(1)},${y(clamp(v, 0)).toFixed(1)}`).join(' ');
        out.push(`<polygon class="area-${side}" points="${x(Date.parse(s.dates[0]) / DAY).toFixed(1)},${y(0).toFixed(1)} ${edge} ${x(Date.parse(s.dates.at(-1)) / DAY).toFixed(1)},${y(0).toFixed(1)}"/>`);
      }
    }
    const bold = s.bold ? ' class="bold"' : '';
    out.push(`<polyline${bold} data-ticker="${esc(s.ticker)}" points="${points}" fill="none" stroke="${s.color}" stroke-width="${s.color === OTHER_COLOR ? 1 : 2}"${s.dash ? ' stroke-dasharray="6 4"' : ''}/>`);
  }
  // direct labels on the colored lines, nudged apart so they don't overlap
  const labels = series.filter(s => s.color !== OTHER_COLOR && !s.noLabel).map(s => ({ s, y: y(s.values.at(-1)) })).sort((a, b) => a.y - b.y);
  let lastY = -Infinity, limit = H - bottom;
  for (const item of labels) lastY = item.y = Math.max(item.y, lastY + 13);
  for (const item of [...labels].reverse()) {  // back up when many low ones would run off the bottom
    item.y = Math.min(item.y, limit);
    limit = item.y - 13;
  }
  for (const item of labels) {
    out.push(`<text${item.s.bold ? ' class="bold"' : ''} x="${x(Date.parse(item.s.dates.at(-1)) / DAY) + 5}" y="${item.y + 4}" fill="${item.s.color}">${esc(item.s.short ?? item.s.ticker)}</text>`);
  }
  out.push('</svg>');
  return out.join('');
}
