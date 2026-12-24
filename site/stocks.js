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

if (typeof module !== 'undefined') module.exports = { filterStocks, stockIndex, searchStocks, commonHoldings, fundHoldings };

if (typeof document !== 'undefined' && document.getElementById('stocks')) {
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const pct = v => `${(v * 100).toFixed(1)}%`;
  const pct2 = v => `${(v * 100).toFixed(2)}%`;
  const state = { all: false, buckets: {} };
  const signed = v => v == null ? '—' : `${v > 0 ? '+' : ''}${pct(v)}`;

  // The theme as a button that opens the fund on the Momentum tab.
  const momentumLink = fund => {
    const button = Object.assign(el('button', `${fund.theme} →`, 'chart-link'), { type: 'button', title: `See ${fund.ticker} on the Momentum tab` });
    button.setAttribute('aria-label', `${fund.theme}: see ${fund.ticker} on the Momentum tab`);
    button.addEventListener('click', () => showInMomentum?.(fund.theme, fund.ticker));
    return button;
  };

  // One ETF in a "1st / 2nd / 3rd" cell. * = known from Yahoo's top 10 only.
  const star = fund => fund.partial_holdings ? '*' : '';
  const etfCell = holder => {
    if (!holder) return el('td', '—');
    const fund = state.funds.get(holder.ticker), cell = el('td', null, 'nowrap');
    cell.append(tickerCell(fund), el('div', `${pct2(holder.weight)}${star(fund)}`));
    return cell;
  };

  // Chart of the ETFs holding one stock: bar length = weight, bar colour and label = the ETF's own momentum status.
  const HOLDERS_SHOWN = 10;
  const renderDetail = (name, holders, note = '') => {
    const shown = holders.slice(0, HOLDERS_SHOWN), funds = shown.map(h => state.funds.get(h.ticker));
    const summary = `${holders.length > shown.length ? `Top ${shown.length} of ${holders.length} ETFs` : `${shown.length} ETF${shown.length === 1 ? '' : 's'}`}`
      + ` holding it, largest weight first. Bar length: weight. Colour: the ETF's own momentum.${note}${funds.some(star) ? ' * From Yahoo, undated, so the weight may be old.' : ''}`;
    const list = el('ol', null, 'holders');
    shown.forEach((h, i) => {
      const fund = funds[i], status = bucket(fund.trend ?? {});
      const row = el('li', null, status ? `bucket-${status.toLowerCase()}` : '');
      row.title = `${fund.name}: ${pct2(h.weight)} in ${name}`;
      const head = el('div', null, 'holder-head'), bar = el('span', null, 'bar'), weight = el('div', null, 'holder-weight');
      head.append(el('b', fund.ticker), momentumLink(fund), el('span', status ?? 'Too new', 'status'),
        el('span', `1M ${signed(fund.trend?.['1m'])} · 3M ${signed(fund.trend?.['3m'])}`, 'note'));
      bar.style.setProperty('--share', h.weight / shown[0].weight);
      weight.append(bar, `${pct2(h.weight)}${star(fund)}`);
      row.append(head, weight);
      list.append(row);
    });
    const detail = document.getElementById('stocks-detail');
    detail.replaceChildren(el('h3', name), el('p', summary, 'note'), list);
    if (detail.getBoundingClientRect().top > innerHeight) detail.scrollIntoView({ block: 'start' });  // narrow screens: it sits below the list
  };

  const stockCell = (name, holders, note) => {
    const button = Object.assign(el('button', name, 'chart-link'), { type: 'button', title: `Show the ETFs holding ${name}` });
    button.addEventListener('click', () => renderDetail(name, holders, note));
    const cell = el('td', null, 'name');
    cell.append(button);
    return cell;
  };

  // Search: the 3 funds with the largest weight in each matching stock. Replaces the table while the box has text.
  // ponytail: loads every holdings file (~1.5 MB, 0.2 MB gzipped) on the first search; have the pipeline write an index if it gets slow.
  const SEARCH_SHOWN = 20;
  let index = null;
  const loadIndex = () => index ??= Promise.all(state.eligible.filter(f => f.top_holdings).map(f =>
    fetch(`data/holdings/${f.ticker}.json`).then(r => {
      if (r.ok) return r.json();
      if (r.status === 404) return null;  // no such file: trying again won't help
      throw new Error(`HTTP ${r.status}`);
    }).catch(() => undefined)))
    .then(files => {
      const failed = files.includes(undefined);
      if (failed) index = null;  // the next search tries again
      const full = files.filter(Boolean);
      const partial = state.eligible.filter(f => f.partial_holdings).map(f => ({ ticker: f.ticker, holdings: f.partial_holdings }));
      return { failed, stocks: stockIndex([...full, ...partial]), loaded: full.length, partial: new Set(partial.map(f => f.ticker)) };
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
      row.append(stockCell(stock.name, stock.funds), el('td', stock.ticker ?? '—', 'ticker'), ...[0, 1, 2].map(n => etfCell(stock.funds[n])));
      body.append(row);
    }
    box.replaceChildren(table);
  };

  const render = () => {
    const query = document.getElementById('stocks-search').value.trim();
    // The filters only apply to the cross-theme list.
    for (const id of ['stocks-bucket', 'stocks-via-etf']) document.getElementById(id).disabled = Boolean(query);
    if (query) return renderSearch(query);
    const choice = document.getElementById('stocks-bucket').value;
    const wanted = choice ? new Set(choice.split(',')) : null;
    const themes = wanted && new Set(Object.keys(state.buckets).filter(t => wanted.has(state.buckets[t])));
    const rows = filterStocks(state.data.stocks, themes, document.getElementById('stocks-via-etf').checked);
    const table = el('table');
    table.append(el('caption', `${rows.length} stocks held by funds in 2 or more ${wanted ? 'of the selected ' : ''}themes. 1st to 3rd: the ETFs with the largest weight in it. Click a stock for a chart.`));
    const head = el('tr');
    [['#', 'num'], ['Stock'], ['Ticker'], ['Buy'], ['Themes', 'num'], ['Funds', 'num'], ['1st'], ['2nd'], ['3rd']]
      .forEach(([t, cls]) => head.append(el('th', t, cls)));
    table.createTHead().append(head);
    const body = table.createTBody();
    rows.slice(0, state.all ? rows.length : STOCKS_SHOWN).forEach((stock, i) => {
      const row = el('tr');
      // Every ETF holding it; `funds` until a stocks.json with `holders` is published.
      const holders = (stock.holders ?? stock.funds).filter(h => state.funds.has(h.ticker) && (!themes || themes.has(state.funds.get(h.ticker).theme)));
      const buy = Object.assign(el('td', stock.direct ? 'Direct' : 'Via ETF', stock.direct ? 'nowrap' : 'nowrap via-etf'), { title: `${stock.listing}${stock.country ? ` · ${stock.country}` : ''}` });
      const inThemes = Object.assign(el('td', stock.themes.length, 'num'), { title: stock.themes.join(', ') });
      row.append(el('td', i + 1, 'num'), stockCell(stock.name, holders, wanted ? ' Only the selected themes.' : ''), el('td', stock.ticker ?? '—', 'ticker'),
        buy, inThemes, el('td', stock.funds.length, 'num'), ...[0, 1, 2].map(n => etfCell(holders[n])));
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
    state.funds = new Map(state.eligible.map(f => [f.ticker, f]));
    for (const theme of screen.themes.map(t => t.theme)) {
      state.buckets[theme] = bucket(themeTrend(screen.funds.filter(f => f.theme === theme && f.status === 'Eligible')));
    }
    const [from, to] = stocks.holdings_as_of;
    document.getElementById('stocks-asof').textContent = `Holdings as of ${from} to ${to}.`;
    document.getElementById('stocks-search').addEventListener('input', () => {
      if (state.index?.failed) state.index = null;
      render();
    });
    document.getElementById('stocks-bucket').addEventListener('input', render);
    document.getElementById('stocks-via-etf').addEventListener('input', render);
    document.getElementById('stocks-more').addEventListener('click', () => { state.all = !state.all; render(); });
    render();
  }).catch(error => {
    document.getElementById('stocks-body').textContent = `Cannot load stocks: ${error.message}`;
  });
}
