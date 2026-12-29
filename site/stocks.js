// Search for stocks and ETFs on the Momentum and Charts tabs, and the ETFs holding a stock (SPEC 6.9). Display only, never scored.
// Uses themeTrend's bucket() and shortStock() from trend.js, which loads first.

// Search index: every company in the funds' holdings files, at any weight. Share classes and listings of one company are
// already joined by the pipeline's `company` key, so their weights add up within a fund.
function stockIndex(files) {
  const companies = new Map();
  for (const file of files) {
    for (const h of file.holdings) {
      if (!h.company || !(h.weight > 0)) continue;
      if (!companies.has(h.company)) companies.set(h.company, { names: new Map(), tickers: new Map(), funds: new Map() });
      const c = companies.get(h.company);
      c.names.set(h.name, Math.max(c.names.get(h.name) ?? 0, h.weight));
      const ticker = h.ticker?.trim().split(/\s+/)[0].toUpperCase();  // "3037 TT" → "3037"
      if (ticker) c.tickers.set(ticker, (c.tickers.get(ticker) ?? 0) + 1);
      c.funds.set(file.ticker, (c.funds.get(file.ticker) ?? 0) + h.weight);
    }
  }
  const ranked = map => [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return [...companies].map(([company, c]) => ({
    company,
    names: ranked(c.names).map(n => n[0]),
    tickers: ranked(c.tickers).map(t => t[0]),
    funds: ranked(c.funds).map(([ticker, weight]) => ({ ticker, weight })),
  }));
}

// Companies whose ticker starts with the query, or with a name containing all its words. Exact ticker first, then most funds.
function searchStocks(index, query) {
  const symbol = query.trim().toUpperCase();
  if (!symbol) return [];
  const words = symbol.split(/\s+/);
  return index
    .map(c => ({ ...c, exact: c.tickers.includes(symbol) }))
    .filter(c => c.exact || c.tickers.some(t => t.startsWith(symbol))
      || c.names.some(n => words.every(w => n.toUpperCase().includes(w))))
    .map(c => ({ company: c.company, name: c.names[0], ticker: c.exact ? symbol : c.tickers[0], exact: c.exact, funds: c.funds, etf: Boolean(c.etf) }))
    .sort((a, b) => b.exact - a.exact || b.funds.length - a.funds.length || (b.funds[0]?.weight ?? 0) - (a.funds[0]?.weight ?? 0));
}

// A theme's shared holdings (Momentum tab): companies in 2+ of the files by average weight over all of them, a fund without the
// company counting as 0. With a single file there is nothing to share, so its own largest holdings.
function commonHoldings(files, n = 10) {
  return stockIndex(files)
    .filter(c => c.funds.length >= Math.min(2, files.length))
    .map(c => ({ company: c.company, name: c.names[0], ticker: c.tickers[0], held: c.funds.length, weight: c.funds.reduce((sum, f) => sum + f.weight, 0) / files.length }))
    .sort((a, b) => b.weight - a.weight || b.held - a.held || (a.name < b.name ? -1 : 1))
    .slice(0, n);
}

// One fund's largest companies, each with its average weight over the theme's `files` (a fund without the company counts as 0).
function fundHoldings(file, files, n = 10) {
  const average = new Map(stockIndex(files).map(c => [c.company, c.funds.reduce((sum, f) => sum + f.weight, 0) / files.length]));
  return stockIndex([file])
    .map(c => ({ company: c.company, name: c.names[0], ticker: c.tickers[0], weight: c.funds[0].weight, average: average.get(c.company) ?? 0 }))
    .sort((a, b) => b.weight - a.weight || (a.name < b.name ? -1 : 1))
    .slice(0, n);
}

if (typeof module !== 'undefined') module.exports = { stockIndex, etfIndex, searchStocks, commonHoldings, fundHoldings };

// Address of a stock on the Charts tab. `key`: Yahoo symbol or the holdings files' company key.
const chartLink = (name, key) => Object.assign(document.createElement('a'), { href: `#charts/${encodeURIComponent(key)}`, textContent: name });

// The charts published by the nightly job: candles/index.json, or null before its first run. Loaded once; a failure is retried.
// `fresh` asks again, as a tab can stay open over the nightly update.
let chartIndex = null;
const loadChartIndex = fresh => chartIndex = (!fresh && chartIndex) || fetch('data/candles/index.json', { cache: 'no-cache' }).then(r => {
  if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
  return r.ok ? r.json() : null;
}).catch(error => { chartIndex = null; throw error; });

// ETFs as search entries, like stockIndex()'s, with the ticker as key: the site's own first, then the other charted ones.
function etfIndex(screen, charts = []) {
  const entry = (ticker, name) => ({ company: ticker, names: [name], tickers: [ticker], funds: [], etf: true });
  const own = [...screen.funds.map(f => entry(f.ticker, f.name)), ...(screen.reference ?? []).map(r => entry(r.ticker, `${r.label} sector fund`)),
    ...(screen.benchmark ? [entry(screen.benchmark, `${screen.benchmark}, the benchmark`)] : [])];
  const known = new Set(own.map(e => e.company));
  return [...own, ...charts.filter(c => c.etf && !known.has(c.symbol)).map(c => entry(c.symbol, c.name))];
}

// {stocks: stockIndex() with Yahoo's symbols added, etfs: etfIndex(), funds: ticker -> any screened fund, missing}. Loaded once; again after a failed file.
// ponytail: loads every holdings file (~1.5 MB, 0.2 MB gzipped) on the first search or chart; have the pipeline write an index if it gets slow.
let holdingsIndex = null;
function loadHoldingsIndex() {
  return holdingsIndex ??= (async () => {
    const response = await fetch('data/screen.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const screen = await response.json(), eligible = screen.funds.filter(f => f.status === 'Eligible');
    const files = await Promise.all(eligible.filter(f => f.top_holdings).map(f =>
      fetch(`data/holdings/${f.ticker}.json`).then(r => {
        if (r.ok) return r.json();
        if (r.status === 404) return null;  // no such file: trying again won't help
        throw new Error(`HTTP ${r.status}`);
      }).catch(() => undefined)));
    const charts = await loadChartIndex().catch(() => undefined);
    if (files.includes(undefined) || charts === undefined) holdingsIndex = null;  // the next search tries again
    const full = files.filter(Boolean), symbols = new Map((charts?.stocks ?? []).map(c => [c.company, c.symbol]));
    const partial = eligible.filter(f => f.partial_holdings).map(f => ({ ticker: f.ticker, holdings: f.partial_holdings }));
    const stocks = stockIndex([...full, ...partial]).map(s => {
      const symbol = symbols.get(s.company);
      return symbol ? { ...s, tickers: [symbol, ...s.tickers.filter(t => t !== symbol)] } : s;
    });
    // Charted stocks that no eligible fund holds, only a defensive sector fund.
    const known = new Set(stocks.flatMap(s => symbols.get(s.company) ?? []));
    for (const c of charts?.stocks ?? []) {
      if (c.company && !known.has(c.symbol)) { known.add(c.symbol); stocks.push({ company: c.company, names: [c.name], tickers: [c.symbol], funds: [] }); }
    }
    return { stocks, etfs: etfIndex(screen, charts?.stocks), funds: new Map(screen.funds.map(f => [f.ticker, f])), missing: eligible.length - full.length - partial.length };
  })().catch(error => { holdingsIndex = null; throw error; });
}

const node = (tag, text, className) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: className ?? '' });
const signedPercent = v => v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;

// The fund's theme as a button that opens the fund on the Momentum tab.
function themeButton(fund) {
  const button = Object.assign(node('button', `${fund.theme} →`, 'chart-link'), { type: 'button', title: `See ${fund.ticker} on the Momentum tab` });
  button.setAttribute('aria-label', `${fund.theme}: see ${fund.ticker} on the Momentum tab`);
  button.addEventListener('click', () => showInMomentum?.(fund.theme, fund.ticker));
  return button;
}

// The ETFs holding one stock: the 3 largest weights, one line each, and all of them with momentum under "Show all".
// `holders`: [{ticker, weight}], largest first. In the details, bar length = weight, bar colour and label = the ETF's own momentum status.
const HOLDERS_SHOWN = 3;
function renderHolders(box, name, holders, funds) {
  if (!holders.length) return box.replaceChildren(node('h3', 'ETFs holding it'), node('p', 'None of the eligible thematic funds.', 'note'));
  const weight = h => `${(h.weight * 100).toFixed(2)}%${funds.get(h.ticker).partial_holdings ? '*' : ''}`;  // * = from Yahoo's top 10
  const footnote = list => list.some(h => funds.get(h.ticker).partial_holdings) ? '* From Yahoo, undated, so the weight may be old.' : '';
  const top = node('ul', null, 'holders-top');
  for (const h of holders.slice(0, HOLDERS_SHOWN)) {
    const row = node('li');
    row.append(chartLink(h.ticker, h.ticker), themeButton(funds.get(h.ticker)), node('b', weight(h)));
    row.title = funds.get(h.ticker).name;
    top.append(row);
  }
  const list = node('ol', null, 'holders');
  for (const h of holders) {
    const fund = funds.get(h.ticker), status = bucket(fund.trend ?? {});
    const row = node('li', null, status ? `bucket-${status.toLowerCase()}` : '');
    row.title = `${fund.name}: ${weight(h)} in ${name}`;
    const head = node('div', null, 'holder-head'), bar = node('span', null, 'bar'), line = node('div', null, 'holder-weight');
    head.append(chartLink(fund.ticker, fund.ticker), themeButton(fund), node('span', status ?? 'Too new', 'status'), node('span', `1M ${signedPercent(fund.trend?.['1m'])} · 3M ${signedPercent(fund.trend?.['3m'])}`, 'note'));
    bar.style.setProperty('--share', h.weight / holders[0].weight);
    line.append(bar, weight(h));
    row.append(head, line);
    list.append(row);
  }
  const details = node('details');
  details.append(node('summary', holders.length > HOLDERS_SHOWN ? `Show all ${holders.length} with details` : 'Show details'), ...(footnote(holders) ? [node('p', footnote(holders), 'note')] : []), list);
  box.replaceChildren(node('h3', 'ETFs holding it'), top, details);
}

// Search boxes: every form.stock-search on the page, with an input, a result list and a status line.
if (typeof document !== 'undefined') {
  const RESULTS_SHOWN = 6;  // of stocks and of ETFs, so neither hides the other
  for (const form of document.querySelectorAll('form.stock-search')) {
    const input = form.querySelector('input'), list = form.querySelector('ul'), status = form.querySelector('[role=status]');
    const show = (items, text) => { list.replaceChildren(...items); list.hidden = !items.length; status.textContent = text; };
    const search = async () => {
      const query = input.value.trim();
      if (!query) return show([], '');
      if (!holdingsIndex) show([], 'Loading…');
      let index;
      try { index = await loadHoldingsIndex(); } catch { return show([], 'Cannot load the search. Type again to retry.'); }
      if (input.value.trim() !== query) return;  // the box changed while loading
      const stocks = searchStocks(index.stocks, query), etfs = searchStocks(index.etfs, query), count = stocks.length + etfs.length;
      const found = [...stocks.slice(0, RESULTS_SHOWN), ...etfs.slice(0, RESULTS_SHOWN)].sort((a, b) => b.exact - a.exact);
      const partly = index.missing ? ` ${index.missing} funds' holdings could not be searched.` : '';
      show(found.map(match => {
        const item = node('li'), link = chartLink(match.etf ? match.name : shortStock(match.name), match.company);
        link.title = match.name;
        link.append(node('span', `${match.ticker ?? '—'} · ${match.etf ? 'ETF' : 'Stock'}`, 'note'));
        item.append(link);
        return item;
      }), !count ? `No stock or ETF here matches "${query}".${partly}` : `${count > found.length ? `${found.length} of ${count} matches.` : ''}${partly}`);
    };
    input.addEventListener('input', search);
    form.addEventListener('submit', async event => {  // Enter opens the first match
      event.preventDefault();
      await search();
      list.querySelector('a')?.click();
    });
    list.addEventListener('click', event => { if (event.target.closest('a')) { input.value = ''; show([], ''); } });
  }
}
