// Stocks tab (SPEC 6.9). Reads data/stocks.json (built by the pipeline) and screen.json for each theme's momentum box.
// Display only, never scored. Uses themeTrend() and bucket() from trend.js, which loads first.
const STOCKS_SHOWN = 50;

// Keep only the funds in `themes` (null = all), drop stocks left with fewer than 2 themes, re-rank.
function filterStocks(stocks, themes, viaEtfOnly) {
  const rows = [];
  for (const stock of stocks) {
    if (viaEtfOnly && stock.direct) continue;
    const funds = themes ? stock.funds.filter(f => themes.has(f.theme)) : stock.funds;
    const inThemes = [...new Set(funds.map(f => f.theme))].sort();
    if (inThemes.length < 2) continue;
    const avg = funds.reduce((sum, f) => sum + f.weight, 0) / funds.length;
    rows.push({ ...stock, funds, themes: inThemes, avg_weight: avg });
  }
  return rows.sort((a, b) => b.themes.length - a.themes.length || b.funds.length - a.funds.length
    || b.avg_weight - a.avg_weight || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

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
    .map(c => ({ name: c.names[0], ticker: c.exact ? symbol : c.tickers[0], exact: c.exact, funds: c.funds }))
    .sort((a, b) => b.exact - a.exact || b.funds.length - a.funds.length || b.funds[0].weight - a.funds[0].weight);
}

// A theme's shared holdings (Momentum tab): companies in 2+ of the files by average weight over all of them, a fund without the
// company counting as 0. With a single file there is nothing to share, so its own largest holdings.
function commonHoldings(files, n = 10) {
  return stockIndex(files)
    .filter(c => c.funds.length >= Math.min(2, files.length))
    .map(c => ({ name: c.names[0], ticker: c.tickers[0], held: c.funds.length, weight: c.funds.reduce((sum, f) => sum + f.weight, 0) / files.length }))
    .sort((a, b) => b.weight - a.weight || b.held - a.held || (a.name < b.name ? -1 : 1))
    .slice(0, n);
}

// One fund's largest companies, each with its average weight over the theme's `files` (a fund without the company counts as 0).
function fundHoldings(file, files, n = 10) {
  const average = new Map(stockIndex(files).map(c => [c.company, c.funds.reduce((sum, f) => sum + f.weight, 0) / files.length]));
  return stockIndex([file])
    .map(c => ({ name: c.names[0], ticker: c.tickers[0], weight: c.funds[0].weight, average: average.get(c.company) ?? 0 }))
    .sort((a, b) => b.weight - a.weight || (a.name < b.name ? -1 : 1))
    .slice(0, n);
}

if (typeof module !== 'undefined') module.exports = { filterStocks, stockIndex, searchStocks, commonHoldings, fundHoldings };

if (typeof document !== 'undefined' && document.getElementById('stocks')) {
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const pct = v => `${(v * 100).toFixed(1)}%`;
  const state = { all: false, buckets: {} };
  const signed = v => v == null ? '—' : `${v > 0 ? '+' : ''}${pct(v)}`;

  // The theme as a button that opens the fund on the Momentum tab.
  const momentumLink = fund => {
    const button = Object.assign(el('button', `${fund.theme} →`, 'chart-link'), { type: 'button', title: `See ${fund.ticker} on the Momentum tab` });
    button.setAttribute('aria-label', `${fund.theme}: see ${fund.ticker} on the Momentum tab`);
    button.addEventListener('click', () => showInMomentum?.(fund.theme, fund.ticker));
    return button;
  };

  // Funds holding one stock, largest weight first; the top one is the most direct way to own it through an ETF.
  const renderDetail = stock => {
    const table = el('table', null, 'heatmap');
    table.append(el('caption', `${stock.name}: ${stock.listing}. Funds holding it at 1% or more, largest weight first; the top one is highlighted.`));
    const head = el('tr');
    ['Fund', 'Theme', 'Momentum', 'Weight'].forEach(t => head.append(el('th', t)));
    table.createTHead().append(head);
    const body = table.createTBody();
    stock.funds.forEach((f, i) => {
      const row = el('tr', null, i === 0 ? 'top' : '');
      const theme = el('td');
      theme.append(momentumLink(f));
      row.append(el('td', f.ticker), theme, el('td', state.buckets[f.theme] ?? '—'), el('td', pct(f.weight), 'num'));
      body.append(row);
    });
    document.getElementById('stocks-detail').replaceChildren(table);
  };

  // Search: the 3 funds with the largest weight in each matching stock. Replaces the table while the box has text.
  // ponytail: loads every holdings file (~1.5 MB, 0.2 MB gzipped) on the first search; have the pipeline write an index if it gets slow.
  const SEARCH_SHOWN = 20;
  let index = null;
  const loadIndex = () => index ??= Promise.all(state.eligible.filter(f => f.top_holdings).map(f =>
    fetch(`data/holdings/${f.ticker}.json`).then(r => (r.ok ? r.json() : null)).catch(() => null)))
    .then(files => {
      const full = files.filter(Boolean);
      const partial = state.eligible.filter(f => f.partial_holdings).map(f => ({ ticker: f.ticker, holdings: f.partial_holdings }));
      return { stocks: stockIndex([...full, ...partial]), loaded: full.length, partial: new Set(partial.map(f => f.ticker)) };
    });

  const renderSearch = async query => {
    const box = document.getElementById('stocks-body');
    document.getElementById('stocks-more').hidden = true;
    if (!state.index) {
      box.replaceChildren(el('p', 'Loading holdings…'));
      state.index = await loadIndex();
      return render();  // the box may have changed while loading
    }
    const { loaded, partial } = state.index, missing = state.eligible.length - loaded - partial.size;
    const coverage = `Searched ${loaded} of ${state.eligible.length} eligible funds in full`
      + `${partial.size ? `, and ${partial.size} by their top 10 holdings only (marked *, from Yahoo, undated, so weights may be old)` : ''}.`
      + `${missing ? ` ${missing} could not be searched.` : ''}`;
    const found = searchStocks(state.index.stocks, query);
    if (!found.length) {
      return box.replaceChildren(el('p', `No stock matches "${query}". Try its ticker or full company name. ${coverage}`));
    }
    const table = el('table');
    table.append(el('caption', `Top 3 ETFs by weight in each stock.${found.length > SEARCH_SHOWN ? ` First ${SEARCH_SHOWN} of ${found.length} matches.` : ''} ${coverage}`));
    const head = el('tr');
    ['Stock', 'Ticker', '1st', '2nd', '3rd'].forEach(t => head.append(el('th', t)));
    table.createTHead().append(head);
    const body = table.createTBody();
    for (const stock of found.slice(0, SEARCH_SHOWN)) {
      const row = el('tr');
      row.append(el('td', stock.name, 'name'), el('td', stock.ticker ?? '—', 'ticker'));
      for (let i = 0; i < 3; i++) {
        const cell = el('td', stock.funds[i] ? null : '—');
        if (stock.funds[i]) {
          const fund = state.eligible.find(f => f.ticker === stock.funds[i].ticker);
          cell.append(tickerCell(fund), ` ${(stock.funds[i].weight * 100).toFixed(2)}%${partial.has(fund.ticker) ? '*' : ''}`, el('div', `1M ${signed(fund.trend?.['1m'])} · 3M ${signed(fund.trend?.['3m'])}`, 'note'), momentumLink(fund));
        }
        row.append(cell);
      }
      body.append(row);
    }
    box.replaceChildren(table);
  };

  const render = () => {
    const query = document.getElementById('stocks-search').value.trim();
    // The filters only apply to the cross-theme list.
    for (const id of ['stocks-bucket', 'stocks-via-etf']) document.getElementById(id).disabled = Boolean(query);
    document.getElementById('stocks-detail').hidden = Boolean(query);
    if (query) return renderSearch(query);
    const choice = document.getElementById('stocks-bucket').value;
    const wanted = choice ? new Set(choice.split(',')) : null;
    const themes = wanted && new Set(Object.keys(state.buckets).filter(t => wanted.has(state.buckets[t])));
    const rows = filterStocks(state.data.stocks, themes, document.getElementById('stocks-via-etf').checked);
    const table = el('table');
    table.append(el('caption', `${rows.length} stocks held by funds in 2 or more ${wanted ? 'of the selected ' : ''}themes.`));
    const head = el('tr');
    [['#', 'num'], ['Stock'], ['Ticker'], ['Country'], ['Buy'], ['Themes', 'num'], ['Funds', 'num'], ['Avg weight', 'num'], ['Theme names']]
      .forEach(([t, cls]) => head.append(el('th', t, cls)));
    table.createTHead().append(head);
    const body = table.createTBody();
    rows.slice(0, state.all ? rows.length : STOCKS_SHOWN).forEach((stock, i) => {
      const row = el('tr');
      const name = el('button', stock.name, 'chart-link');
      name.type = 'button';
      name.addEventListener('click', () => renderDetail(stock));
      const nameCell = el('td', null, 'name');
      nameCell.append(name);
      const buy = Object.assign(el('td', stock.direct ? 'Direct' : 'Via ETF', stock.direct ? 'nowrap' : 'nowrap via-etf'), { title: stock.listing });
      const names = Object.assign(el('td', stock.themes.join(', '), 'holdings'), { title: stock.themes.join(', ') });
      row.append(el('td', i + 1, 'num'), nameCell, el('td', stock.ticker ?? '—', 'ticker'), el('td', stock.country ?? '—', 'nowrap'),
        buy, el('td', stock.themes.length, 'num'), el('td', stock.funds.length, 'num'), el('td', pct(stock.avg_weight), 'num'), names);
      body.append(row);
    });
    document.getElementById('stocks-body').replaceChildren(table);
    const more = document.getElementById('stocks-more');
    more.hidden = rows.length <= STOCKS_SHOWN;
    more.textContent = state.all ? `Show top ${STOCKS_SHOWN}` : `Show all ${rows.length}`;
  };

  Promise.all(['data/stocks.json', 'data/screen.json'].map(url => fetch(url).then(r => {
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  }))).then(([stocks, screen]) => {
    state.data = stocks;
    state.eligible = screen.funds.filter(f => f.status === 'Eligible');
    for (const theme of screen.themes.map(t => t.theme)) {
      state.buckets[theme] = bucket(themeTrend(screen.funds.filter(f => f.theme === theme && f.status === 'Eligible')));
    }
    const [from, to] = stocks.holdings_as_of;
    document.getElementById('stocks-asof').textContent = `Holdings as of ${from} to ${to}.`;
    document.getElementById('stocks-search').addEventListener('input', render);
    document.getElementById('stocks-bucket').addEventListener('input', render);
    document.getElementById('stocks-via-etf').addEventListener('input', render);
    document.getElementById('stocks-more').addEventListener('click', () => { state.all = !state.all; render(); });
    render();
  }).catch(error => {
    document.getElementById('stocks-body').textContent = `Cannot load stocks: ${error.message}`;
  });
}
