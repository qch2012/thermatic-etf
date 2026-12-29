// Status line in the top bar and stale banner (SPEC 6.6). Reads data/screen.json on its own; app.js is not involved.
// "Trading days" = weekdays (no holiday calendar). Stale = more than 2 of them since the latest price date.
const STALE_AFTER = 2;

function tradingDaysSince(asOf, now) {
  let days = 0;
  const day = new Date(`${asOf}T00:00:00Z`);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (day.setUTCDate(day.getUTCDate() + 1); day.getTime() <= end; day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() % 6 !== 0) days++;
  }
  return days;
}

function describe(data, now) {
  const failed = data.failed_fetches;
  const names = failed.length ? ` (${failed.slice(0, 10).map(f => f.ticker).join(', ')}${failed.length > 10 ? ', …' : ''})` : '';
  // Short, to fit beside the title; the run time and failed tickers are in its tooltip.
  const line = `Data ${data.data_as_of ?? 'unknown'} · ${data.funds.length} funds${failed.length ? ` · ${failed.length} failed` : ''}`;
  const title = `Last run ${data.generated_at.slice(0, 16).replace('T', ' ')} UTC · ${failed.length} failed fetches${names}`;
  const days = data.data_as_of ? tradingDaysSince(data.data_as_of, now) : null;
  const banner = days != null && days <= STALE_AFTER ? null
    : `Stale data: ${days == null ? 'there are no prices' : `the latest prices are from ${data.data_as_of}, ${days} trading days ago`}. The last daily refresh may have failed.`;
  return { line, title, banner };
}

// Our Fear & Greed gauge (SPEC 6.10, pipeline/gauge.py), for the top bar: red at Extreme fear, the one reading with an
// edge in the backtest (docs/fear-greed-backtest.md); a grey "No signal" chip at any other reading; null when the run has none.
// Depth in σ, drawn on a bar from BAR_FROM (where Extreme fear starts) to BAR_TO; `fill` is 0–1, null for older files.
const BAR_FROM = 1.5, BAR_TO = 6;
function fearGreed(data) {
  const g = data.fear_greed;
  if (!g) return null;
  const about = `Our own gauge, not CNN's. As of ${g.as_of}.`;
  if (g.label !== 'Extreme fear') return {
    text: `○ No signal · ${g.label} ${g.score}`,
    fill: g.sigma == null ? null : 0,
    title: `No signal. Turns red at Extreme fear (under 25), the only reading followed by better returns. ${about}`,
    className: 'fear-greed fg-quiet',
  };
  const depth = g.sigma == null ? null : -g.sigma;
  return {
    text: `${g.backwardation ? '●●' : '●'} Extreme fear ${depth == null ? g.score : `· ${depth.toFixed(1)}σ`}`,
    fill: depth == null ? null : Math.max(0, Math.min(1, (depth - BAR_FROM) / (BAR_TO - BAR_FROM))),
    title: (depth == null ? '' : `${depth.toFixed(1)}σ from normal (Extreme fear starts at 1.5σ). Past lows came near the 4σ tick; COVID reached 5.8σ. `)
      + (g.backwardation ? '●● = VIX also above VIX3M, deeper panic. ' : '')
      + `Since 2010, QQQ rose 11% on average over the next 3 months, often after falling further first. ${about}`,
    className: `fear-greed fg-extreme-fear${g.backwardation ? ' fg-backwardation' : ''}`,
  };
}

// Crisis context (SPEC 6.11, pipeline/gauge.py): are stocks, Treasuries and gold all down over 3 months, and did the trend fund DBMF
// rise? Amber when all three are down, else grey; never green or red, as it is not a signal. Null when the run has none.
function crisisHedge(data) {
  const h = data.crisis_hedge;
  if (!h) return null;
  const percent = v => { const n = Math.round(v * 100); return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}%`; };
  const { SPY, IEF, GLD, DBMF } = h.returns, down = [SPY, IEF, GLD].filter(v => v < 0).length;
  return {
    text: `Stocks, bonds, gold: ${h.all_down ? 'all' : `${down} of 3`} down · DBMF ${percent(DBMF)}`,
    title: `3 months: stocks (SPY) ${percent(SPY)}, Treasuries (IEF) ${percent(IEF)}, gold (GLD) ${percent(GLD)}, trend fund (DBMF) ${percent(DBMF)}. `
      + `DBMF can gain when all three fall. It did in the slow fall of 2022, but lost in fast shocks like April 2025. Context, not a signal. As of ${h.as_of}.`,
    className: `fear-greed ${h.all_down ? 'hedge-all-down' : 'fg-quiet'}`,
  };
}

function mount(parent, tag, text, role) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (role) el.setAttribute('role', role);
  parent.append(el);
  return el;
}

async function showStatus() {
  const root = document.querySelector('#data-status'), top = document.querySelector('#data-line');
  try {
    const response = await fetch('data/screen.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const { line, title, banner } = describe(data, new Date());
    const gauge = fearGreed(data);
    // data-tip: the site's instant tooltip (trend.js); the browser's own title waits for a still mouse.
    if (gauge) {
      const chip = Object.assign(document.querySelector('#fear-greed'), { textContent: gauge.text, className: gauge.className });
      chip.dataset.tip = gauge.title;
      if (gauge.fill != null) {
        const bar = mount(chip, 'span', '');
        bar.className = 'fg-bar';
        bar.style.setProperty('--fill', `${(gauge.fill * 100).toFixed(1)}%`);
      }
    }
    const hedge = crisisHedge(data);
    if (hedge) Object.assign(document.querySelector('#crisis-hedge'), { textContent: hedge.text, className: hedge.className }).dataset.tip = hedge.title;
    if (banner) mount(root, 'p', banner, 'alert').className = 'banner';
    top.textContent = line;
    top.dataset.tip = title;
  } catch (error) {
    mount(root, 'p', `Stale data: cannot read the latest data (${error.message}).`, 'alert');
  }
}

if (typeof module !== 'undefined') module.exports = { describe, tradingDaysSince, fearGreed, crisisHedge };
else showStatus();
