// Stock search on the Momentum tab, and the ETFs holding a stock, shown on the Charts tab (SPEC 6.9). Display only, never scored.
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
    .map(c => ({ company: c.company, name: c.names[0], ticker: c.exact ? symbol : c.tickers[0], exact: c.exact, funds: c.funds }))
    .sort((a, b) => b.exact - a.exact || b.funds.length - a.funds.length || b.funds[0].weight - a.funds[0].weight);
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

if (typeof module !== 'undefined') module.exports = { stockIndex, searchStocks, commonHoldings, fundHoldings };

// Address of a stock on the Charts tab. `key`: Yahoo symbol or the holdings files' company key.
const chartLink = (name, key) => Object.assign(document.createElement('a'), { href: `#charts/${encodeURIComponent(key)}`, textContent: name });

// {stocks: stockIndex(), funds: ticker -> eligible fund, loaded, partial, failed}. Loaded once; again after a failed file.
// ponytail: loads every holdings file (~1.5 MB, 0.2 MB gzipped) on the first search or chart; have the pipeline write an index if it gets slow.
let holdingsIndex = null;
function loadHoldingsIndex() {
  return holdingsIndex ??= (async () => {
    const response = await fetch('data/screen.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const eligible = (await response.json()).funds.filter(f => f.status === 'Eligible');
    const files = await Promise.all(eligible.filter(f => f.top_holdings).map(f =>
      fetch(`data/holdings/${f.ticker}.json`).then(r => {
        if (r.ok) return r.json();
        if (r.status === 404) return null;  // no such file: trying again won't help
        throw new Error(`HTTP ${r.status}`);
      }).catch(() => undefined)));
    if (files.includes(undefined)) holdingsIndex = null;  // the next search tries again
    const full = files.filter(Boolean);
    const partial = eligible.filter(f => f.partial_holdings).map(f => ({ ticker: f.ticker, holdings: f.partial_holdings }));
    return { stocks: stockIndex([...full, ...partial]), funds: new Map(eligible.map(f => [f.ticker, f])), missing: eligible.length - full.length - partial.length };
  })().catch(error => { holdingsIndex = null; throw error; });
}

// The ETFs holding one stock: bar length = weight, bar colour and label = the ETF's own momentum status. `holders`: [{ticker, weight}].
function renderHolders(box, name, holders, funds) {
  const el = (tag, text, className) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: className ?? '' });
  const signed = v => v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
  const HOLDERS_SHOWN = 10;
  const shown = holders.slice(0, HOLDERS_SHOWN), star = fund => fund.partial_holdings ? '*' : '';  // * = known from Yahoo's top 10 only
  if (!shown.length) return box.replaceChildren(el('h3', 'ETFs holding it'), el('p', 'None of the eligible thematic funds.', 'note'));
  const count = `${holders.length > shown.length ? `Top ${shown.length} of ${holders.length}` : shown.length} ETF${holders.length === 1 ? '' : 's'}`;
  const note = `${count}, largest weight first. Colour: the ETF's own momentum.`
    + (shown.some(h => star(funds.get(h.ticker))) ? ' * From Yahoo, undated, so the weight may be old.' : '');
  const list = el('ol', null, 'holders');
  for (const h of shown) {
    const fund = funds.get(h.ticker), status = bucket(fund.trend ?? {}), weight = `${(h.weight * 100).toFixed(2)}%${star(fund)}`;
    const row = el('li', null, status ? `bucket-${status.toLowerCase()}` : '');
    row.title = `${fund.name}: ${weight} in ${name}`;
    const theme = Object.assign(el('button', `${fund.theme} →`, 'chart-link'), { type: 'button', title: `See ${fund.ticker} on the Momentum tab` });
    theme.setAttribute('aria-label', `${fund.theme}: see ${fund.ticker} on the Momentum tab`);
    theme.addEventListener('click', () => showInMomentum?.(fund.theme, fund.ticker));
    const head = el('div', null, 'holder-head'), bar = el('span', null, 'bar'), line = el('div', null, 'holder-weight');
    head.append(el('b', fund.ticker), theme, el('span', status ?? 'Too new', 'status'), el('span', `1M ${signed(fund.trend?.['1m'])} · 3M ${signed(fund.trend?.['3m'])}`, 'note'));
    bar.style.setProperty('--share', h.weight / shown[0].weight);
    line.append(bar, weight);
    row.append(head, line);
    list.append(row);
  }
  box.replaceChildren(el('h3', 'ETFs holding it'), el('p', note, 'note'), list);
}

if (typeof document !== 'undefined' && document.getElementById('stock-search')) {
  const RESULTS_SHOWN = 8;
  const input = document.getElementById('stock-search'), list = document.getElementById('stock-results'), status = document.getElementById('stock-status');
  const show = (items, text) => { list.replaceChildren(...items); list.hidden = !items.length; status.textContent = text; };
  const search = async () => {
    const query = input.value.trim();
    if (!query) return show([], '');
    if (!holdingsIndex) show([], 'Loading holdings…');
    let index;
    try { index = await loadHoldingsIndex(); } catch { return show([], 'Cannot load holdings. Type again to retry.'); }
    if (input.value.trim() !== query) return;  // the box changed while loading
    const found = searchStocks(index.stocks, query);
    const partly = index.missing ? ` ${index.missing} funds could not be searched.` : '';
    show(found.slice(0, RESULTS_SHOWN).map(stock => {
      const item = document.createElement('li'), link = chartLink(shortStock(stock.name), stock.company);
      link.title = stock.name;
      link.append(Object.assign(document.createElement('span'), { className: 'note', textContent: `${stock.ticker ?? '—'} · ${stock.funds.length} ETF${stock.funds.length === 1 ? '' : 's'}` }));
      item.append(link);
      return item;
    }), !found.length ? `No eligible fund holds a stock matching "${query}".${partly}`
      : `${found.length > RESULTS_SHOWN ? `First ${RESULTS_SHOWN} of ${found.length} matches.` : ''}${partly}`);
  };
  input.addEventListener('input', search);
  document.getElementById('stock-form').addEventListener('submit', async event => {  // Enter opens the first match
    event.preventDefault();
    await search();
    list.querySelector('a')?.click();
  });
  list.addEventListener('click', event => { if (event.target.closest('a')) { input.value = ''; show([], ''); } });
}
