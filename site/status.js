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

// Our Fear & Greed gauge (SPEC 6.10, pipeline/gauge.py), for the top bar: shown only at Extreme fear, the one reading
// with an edge in the backtest (docs/fear-greed-backtest.md); null otherwise, or when the run has none.
function fearGreed(data) {
  const g = data.fear_greed;
  if (g?.label !== 'Extreme fear') return null;
  const parts = Object.entries(g.parts).map(([name, value]) => `${name} ${value}`).join(' · ');
  return {
    text: `Extreme fear ${g.score}`,
    title: `Our own gauge from ${Object.keys(g.parts).length} market signals, each compared with its last two years (50 = its average, 0 or 100 = 3 standard deviations fearful or greedy). Not CNN's index. `
      + `A week ago: ${g.week_ago}. ${parts}. As of ${g.as_of}. `
      + 'Shown only under 25: in our backtest QQQ then rose 12% on average over the next 3 months '
      + '(5 scares since 2021, up 89% of the time, against 4% on an average day). Other readings showed no edge.',
    className: 'fear-greed fg-extreme-fear',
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
    if (gauge) Object.assign(document.querySelector('#fear-greed'), { textContent: gauge.text, className: gauge.className }).dataset.tip = gauge.title;
    if (banner) mount(root, 'p', banner, 'alert').className = 'banner';
    top.textContent = line;
    top.dataset.tip = title;
  } catch (error) {
    mount(root, 'p', `Stale data: cannot read the latest data (${error.message}).`, 'alert');
  }
}

if (typeof module !== 'undefined') module.exports = { describe, tradingDaysSince, fearGreed };
else showStatus();
