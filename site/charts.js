// Charts tab (SPEC 6.9): daily or weekly candles of one stock or ETF with indicators and the user's own lines, watchlists, and the
// ETFs holding the stock. The address is "#charts/<Yahoo symbol>", so Back and reload work. Display only, never scored.
// Uses trend.js, stocks.js, pine.js, indicators.js, vendor/ and drawings.js, which load first.
const CHART_LIBRARY = 'vendor/lightweight-charts-5.4.0.js';

// Candles are [date, open, high, low, close, volume], oldest first. A week is dated by its first trading day.
function weekly(candles) {
  const out = [];
  let current = null;
  for (const [date, open, high, low, close, volume] of candles) {
    const week = Math.floor((Date.parse(date) / 864e5 + 3) / 7);  // 1970-01-01 was a Thursday, so + 3 starts weeks on Monday
    if (week !== current) { out.push([date, open, high, low, close, volume]); current = week; continue; }
    const bar = out.at(-1);
    bar[2] = Math.max(bar[2], high); bar[3] = Math.min(bar[3], low); bar[4] = close; bar[5] += volume;
  }
  return out;
}

// Heikin Ashi candles: averaged, so a trend shows as a run of one colour. Their prices are not real ones.
function heikinAshi(candles) {
  let open, close;
  return candles.map(([date, o, h, l, c, volume], i) => {
    open = i ? (open + close) / 2 : (o + c) / 2;
    close = (o + h + l + c) / 4;
    return [date, open, Math.max(h, open, close), Math.min(l, open, close), close, volume];
  });
}

// What an address key means: {symbol, name, companies}, or null. `charts`: candles/index.json stocks; `stocks`: stockIndex().
// plus etfIndex(). A key is a Yahoo symbol (an ETF's ticker) or a company key; without a price there is no symbol.
function resolveStock(key, charts, stocks) {
  const chart = charts.find(c => c.symbol === key) ?? charts.find(c => c.company === key);
  if (chart) return { symbol: chart.symbol, name: chart.name, companies: charts.filter(c => c.symbol === chart.symbol && c.company).map(c => c.company) };
  const stock = stocks.find(s => s.company === key);
  return stock ? { symbol: null, name: stock.names[0], companies: [key] } : null;
}

// Watchlist rows in order. `key`: symbol, last or change; `down`: high to low. A stock without a price is always last.
function sortWatch(rows, key, down) {
  return [...rows].sort((a, b) => {
    if (a[key] == null || b[key] == null) return (a[key] == null) - (b[key] == null);
    return (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (down ? -1 : 1);
  });
}

// Where each value's bar sits, as {bottom, height} in % of the plot, from a shared zero line. Null for a missing value.
function barSpans(values) {
  const known = values.filter(v => v != null), low = Math.min(0, ...known), size = Math.max(0, ...known) - low || 1;
  return values.map(v => v == null ? null : { bottom: (Math.min(0, v) - low) / size * 100, height: Math.abs(v) / size * 100 });
}

if (typeof module !== 'undefined') module.exports = { weekly, heikinAshi, resolveStock, sortWatch, barSpans };

if (typeof document !== 'undefined' && document.getElementById('charts')) {
  const $ = id => document.getElementById(`charts-${id}`);
  const RANGES = [...CHART_PERIODS.map(([key, label]) => [key, label]), ['5y', '5Y']];
  const state = { range: '1y', key: null, file: null, chart: null, layer: null, dates: [], at: null, quotes: new Map(), folded: matchMedia('(max-width: 40rem)').matches };  // layer: the drawings; at: the candle under the cursor

  // Each loads once; a failure can be retried.
  const once = load => { let saved = null; return () => saved ??= load().catch(error => { saved = null; throw error; }); };
  const getJson = async url => {
    const response = await fetch(url, { cache: 'no-cache' });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  const loadLibrary = once(() => new Promise((resolve, reject) => {  // 200 KB, so only when a chart is opened
    document.head.append(Object.assign(document.createElement('script'), { src: CHART_LIBRARY, onload: resolve, onerror: () => reject(new Error('chart library failed to load')) }));
  }));

  // Kept in this browser only. Private windows may refuse storage; then changes last until the page closes.
  const saved = (key, valid, fallback) => { try { const value = JSON.parse(localStorage.getItem(key)); return valid(value) ? value : fallback; } catch { return fallback; } };
  const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* kept until the page closes */ } };

  const price = v => v.toLocaleString('en-US', { minimumFractionDigits: v < 1 ? 4 : 2, maximumFractionDigits: v < 1 ? 4 : 2 });

  // Watchlists: {active, lists: [{name, items: [{symbol, name}]}]}, always at least one list.
  const isText = v => typeof v === 'string';
  const watch = saved('watchlists', w => Array.isArray(w?.lists) && w.lists.length > 0 && w.lists.every(l => isText(l?.name) && Array.isArray(l.items) && l.items.every(s => isText(s?.symbol) && isText(s.name))),
    { active: 0, lists: [{ name: 'My watchlist', items: [] }] });
  if (!watch.lists[watch.active]) watch.active = 0;
  let sort = { key: 'change', down: true };
  const renderWatch = () => {
    const list = watch.lists[watch.active], symbol = state.file?.symbol, on = list.items.some(s => s.symbol === symbol);
    $('star').setAttribute('aria-pressed', String(on));
    $('star').textContent = on ? `★ In ${list.name}` : `☆ Add to ${list.name}`;
    $('watch').replaceChildren(...watch.lists.map((l, i) => Object.assign(document.createElement('option'), { value: i, textContent: `${l.name} (${l.items.length})` })));
    $('watch').value = watch.active;
    $('watch-delete').disabled = watch.lists.length < 2;
    $('watch-sort').replaceChildren(node('tr'));
    for (const [key, text] of [['symbol', 'Symbol'], ['last', 'Last'], ['change', '%']]) {
      const th = Object.assign(document.createElement('th'), { scope: 'col' }), on = sort.key === key;
      const button = Object.assign(node('button', text), { type: 'button' });
      if (on) th.setAttribute('aria-sort', sort.down ? 'descending' : 'ascending');
      button.addEventListener('click', () => {
        sort = { key, down: on ? !sort.down : key !== 'symbol' };
        renderWatch();
        $('watch-sort').querySelector('[aria-sort] button').focus();
      });
      th.append(button);
      $('watch-sort').firstChild.append(th);
    }
    $('watch-sort').firstChild.append(document.createElement('td'));
    $('watch-items').replaceChildren(...sortWatch(list.items.map(s => ({ ...state.quotes.get(s.symbol), ...s })), sort.key, sort.down).map(s => {
      const row = document.createElement('tr'), name = document.createElement('td'), link = chartLink(s.symbol, s.symbol);
      link.append(node('span', shortStock(s.name), 'note'));
      if (s.symbol === symbol) { link.setAttribute('aria-current', 'page'); row.className = 'open'; }
      name.append(link);
      const last = node('td', s.last == null ? '–' : price(s.last)), moved = node('td', s.change == null ? '–' : `${s.change > 0 ? '+' : ''}${(s.change * 100).toFixed(2)}%`, s.change > 0 ? 'up' : s.change < 0 ? 'down' : '');
      if (s.last != null) row.title = `${s.name}: close of ${s.date}, in ${s.currency}`;
      const remove = Object.assign(node('button', '×'), { type: 'button', title: `Remove ${s.symbol}` }), end = document.createElement('td');
      remove.setAttribute('aria-label', `Remove ${s.symbol} from ${list.name}`);
      remove.addEventListener('click', () => { list.items = list.items.filter(x => x.symbol !== s.symbol); changeWatch(); });
      end.append(remove);
      row.append(name, last, moved, end);
      return row;
    }));
    $('watch-empty').hidden = list.items.length > 0;
    document.querySelector('.watch-table').hidden = !list.items.length;
  };
  const changeWatch = () => { save('watchlists', watch); renderWatch(); };
  const askName = (question, current = '') => prompt(question, current)?.trim();
  $('star').addEventListener('click', () => {
    const list = watch.lists[watch.active], { symbol, name } = state.file;
    list.items = list.items.some(s => s.symbol === symbol) ? list.items.filter(s => s.symbol !== symbol) : [...list.items, { symbol, name }];
    changeWatch();
  });
  $('watch').addEventListener('change', () => { watch.active = Number($('watch').value); changeWatch(); });
  $('watch-new').addEventListener('click', () => {
    const name = askName('Name of the new watchlist');
    if (name) { watch.active = watch.lists.push({ name, items: [] }) - 1; changeWatch(); }
  });
  $('watch-rename').addEventListener('click', () => {
    const list = watch.lists[watch.active], name = askName('New name of this watchlist', list.name);
    if (name) { list.name = name; changeWatch(); }
  });
  $('watch-delete').addEventListener('click', () => {
    const list = watch.lists[watch.active];
    if (list.items.length && !confirm(`Delete "${list.name}" and its ${list.items.length} saved item${list.items.length === 1 ? '' : 's'}?`)) return;
    watch.lists.splice(watch.active, 1);
    watch.active = 0;
    changeWatch();
  });

  // Indicators on the chart: [{id, params, color}], in the order added. The user's Pine scripts: [{code, on}], where on = on the chart.
  const builtIn = id => INDICATORS.find(d => d.id === id);
  const isParams = (d, params) => Object.keys(d.params).every(k => Number.isFinite(params?.[k]));
  const indicators = saved('indicators', v => Array.isArray(v) && v.every(x => builtIn(x?.id) && isParams(builtIn(x.id), x.params)),
    ['volume', 'averages'].map(id => ({ id, params: {} })));
  const scripts = saved('scripts', s => Array.isArray(s) && s.every(x => isText(x?.code)), []);
  const results = new Map();  // Pine results per script, stock and candle size, so other settings redraw at once
  const changeIndicators = () => { save('indicators', indicators.map(({ id, params, color, hidden }) => ({ id, params, color, hidden }))); save('scripts', scripts.map(({ code, on, hidden }) => ({ code, on, hidden }))); renderMenu(); draw(true); };

  const renderMenu = () => {
    const option = (value, text) => Object.assign(node('option', text), { value });
    const group = (label, options) => { const g = Object.assign(document.createElement('optgroup'), { label }); g.append(...options); return g; };
    const off = scripts.flatMap((s, i) => s.on ? [] : [option(`script:${i}`, scriptName(s.code))]);
    $('add').replaceChildren(option('', '+ Add'), group('Indicators', INDICATORS.map(d => option(d.id, d.name))),
      group('Your TradingView scripts', [...off, option('new', 'Paste a script…')]));
  };
  $('add').addEventListener('change', () => {
    const value = $('add').value, d = builtIn(value);
    $('add').value = '';
    if (value === 'new') return editScript(null);
    if (value.startsWith('script:')) Object.assign(scripts[value.slice(7)], { on: true, hidden: false });
    else if (Object.keys(d.params).length || !indicators.some(x => x.id === value)) {  // one without settings is needed only once
      const used = indicators.filter(x => x.id === value).map(x => x.color);
      indicators.push({ id: value, params: Object.fromEntries(Object.entries(d.params).map(([k, [, standard]]) => [k, standard])), color: LINE_COLORS.find(x => !used.includes(x)) ?? LINE_COLORS[0] });
    }
    changeIndicators();
    if (d && indicators.filter(x => x.id === value).length > 1) editIndicator(indicators.at(-1));  // a second one is for other settings
  });

  const ICONS = {
    show: '<path d="M1.5 10S4.5 4.5 10 4.5 18.5 10 18.5 10 15.5 15.5 10 15.5 1.5 10 1.5 10Z"/><circle cx="10" cy="10" r="2.5"/>',
    hide: '<path d="M1.5 10S4.5 4.5 10 4.5 18.5 10 18.5 10 15.5 15.5 10 15.5 1.5 10 1.5 10ZM3 17 17 3"/>',
    table: '<path d="M3 4h14v12H3ZM3 8h14M9 8v8"/>',
    settings: '<circle cx="10" cy="10" r="2.5"/><path d="M10 2v3M10 15v3M2 10h3M15 10h3M4.3 4.3l2.2 2.2M13.5 13.5l2.2 2.2M4.3 15.7l2.2-2.2M13.5 6.5l2.2-2.2"/>',
    remove: '<path d="M5 5l10 10M15 5 5 15"/>',
  };
  const iconButton = (icon, title, action, pressed) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', title, innerHTML: `<svg viewBox="0 0 20 20" aria-hidden="true">${ICONS[icon]}</svg>` });
    b.setAttribute('aria-label', title);
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', action);
    return b;
  };

  // The legend, as on TradingView: in the top left of each panel, one line per indicator with its values at the cursor and, when
  // pointed at, buttons to hide it, show its table, set it up and remove it.
  const nameOf = item => {
    if (!item.id) return scriptName(item.code);
    const values = Object.values(item.params), { name } = builtIn(item.id);
    return values.length && values.length <= 3 ? `${name} ${values.join(' ')}` : name;
  };
  const renderLegend = () => {
    const panes = state.chart.panes(), groups = panes.map((_, i) => { const ul = node('ul', null, 'legend-pane'); if (!i) ul.id = 'charts-legend-main'; return ul; });
    for (const item of [...indicators, ...scripts.filter(s => s.on)]) {
      const name = nameOf(item), li = node('li', null, item.hidden ? 'off' : ''), tools = node('span', null, 'legend-tools');
      item.values = node('span', null, 'legend-values');
      tools.append(iconButton(item.hidden ? 'hide' : 'show', `${item.hidden ? 'Show' : 'Hide'} ${name}`, () => { item.hidden = !item.hidden; changeIndicators(); }));
      if (item.table) tools.append(iconButton('table', `Table of ${name}`, () => { cardAt(item).hidden = !cardAt(item).hidden; save('cards', cards); renderCards(); renderLegend(); }, !cardAt(item).hidden));
      tools.append(iconButton('settings', `Settings of ${name}`, () => item.id ? editIndicator(item) : editScript(item)),
        iconButton('remove', `Remove ${name}`, () => { if (item.id) indicators.splice(indicators.indexOf(item), 1); else item.on = false; changeIndicators(); }));
      li.append(node('span', name), item.values, tools);
      if (item.status) li.append(node('span', item.status, 'legend-problem'));
      (groups[item.hidden ? 0 : item.pane ?? 0] ?? groups[0]).append(li);
    }
    const fold = Object.assign(node('button', state.folded ? `▾ ${groups[0].children.length}` : '▴'), { type: 'button', title: state.folded ? 'Show the indicators' : 'Fold the indicators' });
    fold.setAttribute('aria-expanded', String(!state.folded));
    fold.setAttribute('aria-label', 'Indicators on the price chart');
    fold.setAttribute('aria-controls', 'charts-legend-main');
    fold.addEventListener('click', () => { state.folded = !state.folded; renderLegend(); });
    groups[0].hidden = state.folded;
    $('legend').replaceChildren(...groups);
    $('fold').replaceChildren(...(groups[0].children.length ? [fold] : []));
    placeLegend();
    showValues(state.at);
  };
  // Each panel's lines sit at its top; the first below the price line.
  const placeLegend = () => {
    const top = $('plot').getBoundingClientRect().top;
    state.chart?.panes().forEach((pane, i) => {
      const box = pane.getHTMLElement()?.getBoundingClientRect(), ul = $('legend').children[i];
      if (box && ul) ul.style.top = `${box.top - top + (i ? 4 : $('head').offsetHeight + 6)}px`;
    });
  };
  const paneSizes = new ResizeObserver(() => placeLegend());
  const short = (v, format) => format === 'volume' ? v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 }) : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // The values and signals of candle `i` (null = the last one).
  const showValues = i => {
    state.at = i;
    const at = i ?? state.dates.length - 1;
    state.header?.(at);
    for (const item of [...indicators, ...scripts.filter(s => s.on)]) {
      if (!item.values) continue;
      const viz = item.hidden ? null : item.viz, off = viz && item.code ? hiddenPlots(item.code) : new Set();
      const numbers = (viz?.plots ?? []).filter(p => !off.has(p.title)).slice(0, 6).flatMap(p => {
        const v = p.values[at - p.offset];
        if (v == null || Number.isNaN(v)) return [];
        const span = node('span', short(v, p.strip ? 'volume' : p.format));
        span.style.color = (p.colors ? p.colors[at - p.offset] : p.color)?.slice(0, 7) ?? '';
        return [span];
      });
      const signals = (viz?.shapes ?? []).filter(s => s.about && s.condition[at]).map(s => { const span = node('span', `${GLYPHS[s.style] ?? ''} ${s.about}`); span.style.color = s.color; return span; });
      item.values.replaceChildren(...numbers, ...signals);
    }
  };

  // The indicators' tables, floating over the chart: drag the title (or use the arrow keys) to move, × to hide; the legend's table button
  // brings one back. Kept as shares of the free room, so they stay inside at any size: {name: {x, y, hidden}}.
  const cards = saved('cards', v => v && typeof v === 'object' && Object.values(v).every(p => p && [p.x, p.y].every(n => n >= 0 && n <= 1)), {});
  const cardAt = item => cards[item.id] ??= { x: 0.2, y: item.id === 'momentum' ? 0.8 : 0.25, hidden: matchMedia('(max-width: 40rem)').matches };  // between the legend and the newest candles; a phone has no room
  const renderCards = () => $('cards').replaceChildren(...indicators.filter(item => item.table && !item.hidden && !cardAt(item).hidden).map(item => {
    const at = cardAt(item), card = node('section', null, 'chart-card'), head = node('header'), title = node('h4', item.table.title), table = document.createElement('table'), body = table.createTBody();
    const put = (x, y) => {
      at.x = Math.max(0, Math.min(1, x)); at.y = Math.max(0, Math.min(1, y));
      card.style.left = `${at.x * 100}%`; card.style.top = `${at.y * 100}%`;
      card.style.transform = `translate(${-at.x * 100}%, ${-at.y * 100}%)`;
    };
    const room = () => [Math.max(1, $('cards').clientWidth - card.offsetWidth), Math.max(1, $('cards').clientHeight - card.offsetHeight)];
    for (const cells of item.table.rows) { const row = body.insertRow(); for (const text of cells) row.insertCell().textContent = text; }
    title.tabIndex = 0;
    title.title = 'Drag to move, or use the arrow keys';
    title.addEventListener('keydown', event => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!step) return;
      event.preventDefault();
      put(at.x + step[0] * 0.05, at.y + step[1] * 0.05);
      save('cards', cards);
    });
    title.addEventListener('pointerdown', event => {
      if (event.button) return;
      const { x, y } = at, [w, h] = room();
      title.setPointerCapture(event.pointerId);
      title.onpointermove = e => put(x + (e.clientX - event.clientX) / w, y + (e.clientY - event.clientY) / h);
      title.onpointerup = title.onpointercancel = () => { title.onpointermove = title.onpointerup = title.onpointercancel = null; save('cards', cards); };
    });
    head.append(title, iconButton('remove', `Hide the table of ${nameOf(item)}`, () => { at.hidden = true; save('cards', cards); renderCards(); renderLegend(); }));
    card.append(head, table);
    put(at.x, at.y);
    return card;
  }));

  let editing = null;  // what the open dialog is about
  const editIndicator = item => {
    const d = builtIn(item.id), entries = Object.entries(d.params);
    editing = item;
    $('settings-title').textContent = d.name;
    $('settings-about').textContent = d.about + (d.credit ? ` After ${d.credit}.` : '');
    $('settings-fields').replaceChildren(...entries.map(([key, [text, , min, max, step]]) => {
      const label = node('label', text);
      label.append(Object.assign(document.createElement('input'), { type: 'number', name: key, min, max, step, value: item.params[key], required: true }));
      return label;
    }));
    $('settings-save').hidden = !entries.length;
    $('settings').showModal();
  };
  $('settings-form').addEventListener('submit', () => {
    for (const input of $('settings-fields').querySelectorAll('input')) editing.params[input.name] = input.valueAsNumber;
    changeIndicators();
  });
  $('settings-close').addEventListener('click', () => $('settings').close());

  const editScript = script => {
    editing = script;
    $('script-code').value = script?.code ?? '';
    $('script-delete').hidden = !script;
    $('script').showModal();
  };
  $('script-form').addEventListener('submit', () => {
    const code = $('script-code').value;
    if (!code.trim()) return;
    if (editing) Object.assign(editing, { code, on: true }); else scripts.push({ code, on: true });
    changeIndicators();
  });
  $('script-delete').addEventListener('click', () => {
    if (!confirm(`Delete the script "${scriptName(editing.code)}"?`)) return;
    scripts.splice(scripts.indexOf(editing), 1);
    $('script').close();
    changeIndicators();
  });
  $('script-close').addEventListener('click', () => $('script').close());

  // S&P 500 candles for the Momentum Score.
  const loadBenchmark = once(async () => (await getJson('data/candles/SPY.json'))?.candles);

  // Adds the indicators one after another to `chart`, unless the chart was redrawn meanwhile.
  const addIndicators = async (L, chart, main, candles, week) => {
    for (const item of [...indicators, ...scripts.filter(s => s.on)]) {
      Object.assign(item, { status: '', viz: null, table: null });
      if (item.hidden) continue;
      try {
        let viz, code = 'max_lines_count=500, max_boxes_count=500, max_labels_count=500';
        if (item.id) {
          const d = builtIn(item.id), benchmark = d.benchmark && await loadBenchmark();
          if (state.chart !== chart) return;
          viz = d.draw(candles, item.params, { color: item.color, week, benchmark: benchmark && (week ? weekly(benchmark) : benchmark) });
        } else {
          code = item.code;
          const key = JSON.stringify([state.file.symbol, week, code]);
          if (!results.has(key)) results.set(key, runScript(code, candles, week));
          const { viz: drawn, error } = await results.get(key);
          if (state.chart !== chart) return;
          if (error) throw new Error(error);
          viz = drawn;
        }
        item.pane = viz.overlay ? 0 : chart.panes().length;
        const missing = drawScript(L, chart, main, candles, viz, code);
        if (missing.length) item.status = `Not drawn: ${missing.join(', ')}.`;
        Object.assign(item, { viz, table: viz.table });
      } catch (error) { item.status = error.message; }
      layoutPanes(L, chart);
    }
    renderLegend();
    renderCards();
    requestAnimationFrame(() => {  // the panels exist once the chart is painted
      if (state.chart !== chart) return;
      paneSizes.disconnect();
      for (const pane of chart.panes()) if (pane.getHTMLElement()) paneSizes.observe(pane.getHTMLElement());
      placeLegend();
    });
  };

  const change = (now, before) => before ? `${now >= before ? '+' : ''}${((now / before - 1) * 100).toFixed(2)}%` : '';

  // The prices get 3 parts of the height, each panel below 1. The library copies the price scale's settings to those panels, but they
  // need a plain scale, as MACD goes below zero.
  const layoutPanes = (L, chart) => {
    chart.panes().forEach((p, i) => {
      p.setStretchFactor(i ? 1 : 3);
      if (i) chart.priceScale('right', i).applyOptions({ mode: L.PriceScaleMode.Normal, scaleMargins: { top: 0.1, bottom: 0.1 } });
    });
    $('body').style.setProperty('--panels', chart.panes().length - 1);
  };

  // `keepView`: a changed setting keeps the zoom; a new stock or period sets it.
  const draw = keepView => {
    if (!state.file) return;
    const L = LightweightCharts, week = $('size').value === 'week', view = keepView && state.view;
    state.chart?.remove();
    const style = $('style').value, candles = week ? weekly(state.file.candles) : state.file.candles, shown = style === 'heikin' ? heikinAshi(candles) : candles, closes = candles.map(c => c[4]), last = closes.at(-1);
    const chart = state.chart = L.createChart($('plot'), {
      autoSize: true, layout: { background: { color: 'transparent' }, textColor: '#4b5563', panes: { separatorColor: '#c9ced6' } },
      grid: { vertLines: { color: '#eceef1' }, horzLines: { color: '#eceef1' } }, crosshair: { mode: L.CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#c9ced6' }, timeScale: { borderColor: '#c9ced6' },
      localization: { locale: 'en-US' },
    });
    const digits = last < 1 ? 4 : 2, priceFormat = { type: 'price', precision: digits, minMove: 10 ** -digits };
    const main = style === 'line' ? chart.addSeries(L.LineSeries, { color: '#1f2937', lineWidth: 2, priceFormat })
      : chart.addSeries(L.CandlestickSeries, { upColor: CHART_UP, wickUpColor: CHART_UP, downColor: CHART_DOWN, wickDownColor: CHART_DOWN, borderVisible: false, priceFormat, lastValueVisible: style !== 'heikin', priceLineVisible: style !== 'heikin' });
    main.setData(shown.map(([time, open, high, low, close]) => style === 'line' ? { time, value: close } : { time, open, high, low, close }));
    if (style === 'heikin') main.createPriceLine({ price: last, color: CHART_GREY, lineWidth: 1, lineStyle: L.LineStyle.Dotted, axisLabelVisible: true });  // the real close
    main.priceScale().applyOptions({ mode: $('log').checked ? L.PriceScaleMode.Logarithmic : L.PriceScaleMode.Normal });
    state.layer = new DrawingLayer(drawings[state.file.symbol] ??= [], candles.map(c => c[0]), week, price);
    main.attachPrimitive(state.layer);
    renderTools();

    const end = candles.at(-1)[0];
    state.view = view || { from: state.range === '5y' ? candles[0][0] : periodStart(end, state.range), to: end };
    chart.timeScale().setVisibleRange(state.view);

    state.dates = candles.map(c => c[0]);
    state.at = null;
    state.header = i => {
      const [date, open, high, low, close, volume] = candles[i];
      $('values').textContent = `${week ? 'Week of ' : ''}${date}  O ${price(open)}  H ${price(high)}  L ${price(low)}  C ${price(close)}  ${change(close, candles[i - 1]?.[4])}  Vol ${short(volume, 'volume')}`;
    };
    state.header(candles.length - 1);
    chart.subscribeCrosshairMove(event => showValues(candles[event.logical] && event.point ? event.logical : null));  // logical = position in `candles`

    const from = closes[Math.max(0, candles.findLastIndex(c => c[0] <= periodStart(end, state.range === '5y' ? '1y' : state.range)))];
    $('plot').setAttribute('aria-label', `${week ? 'Weekly' : 'Daily'} ${{ line: 'line', heikin: 'Heikin Ashi' }[style] ?? 'candle'} chart of ${state.file.name}, ${candles[0][0]} to ${end}. Last close ${price(last)} ${state.file.currency}, ${change(last, from)} over ${state.range === '5y' ? '1Y' : RANGES.find(r => r[0] === state.range)[1]}.`);
    addIndicators(L, chart, main, candles, week);
  };

  // The view to keep is the one last asked for, or what the user zoomed or dragged to. Reading it back from a chart that was only just
  // drawn gives a wrong range.
  for (const event of ['wheel', 'pointerup', 'touchend']) {
    $('plot').addEventListener(event, () => requestAnimationFrame(() => { state.view = state.chart?.timeScale().getVisibleRange() ?? state.view; }), { passive: true });
  }

  // Drawing: pick a tool, then drag, or click both ends. A finished line can be clicked, dragged by itself or its ends, and deleted.
  const drawings = saved('drawings', d => d && typeof d === 'object' && Object.values(d).every(list => Array.isArray(list) && list.every(isDrawing)), {});  // per symbol
  const saveDrawings = () => save('drawings', Object.fromEntries(Object.entries(drawings).filter(([, list]) => list.length)));
  let tool = null, grip = null;  // grip: the drawing being moved, or the start of a new one
  const renderTools = () => {
    for (const b of $('tools').querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
    $('erase').disabled = !state.layer?.selected;
    const note = state.layer?.selected?.kind === 'text' ? state.layer.selected : null;
    $('color').disabled = !note;
    if (note) $('color').value = note.color ?? DRAWING_COLOR;
    $('plot').classList.toggle('drawing', Boolean(tool));
    $('plot').classList.toggle('editing', Boolean(tool || state.layer?.selected));
    state.layer?.refresh?.();
  };
  const setTool = name => { tool = name; grip = null; if (state.layer) Object.assign(state.layer, { draft: null, selected: null }); renderTools(); };
  const erase = () => {
    const { items, selected } = state.layer;
    if (!selected) return;
    items.splice(items.indexOf(selected), 1);
    state.layer.selected = null;
    saveDrawings();
    renderTools();
  };
  for (const b of $('tools').querySelectorAll('[data-tool]')) b.addEventListener('click', () => setTool(tool === b.dataset.tool ? null : b.dataset.tool));
  $('erase').addEventListener('click', erase);
  $('color').addEventListener('input', () => {
    const note = state.layer?.selected;
    if (note?.kind !== 'text') return;
    note.color = $('color').value;
    saveDrawings();
    state.layer.refresh();
  });
  document.addEventListener('keydown', event => {
    if (!state.chart || $('main').hidden || $('main').closest('[hidden]') || event.target.closest?.('input, textarea, select, dialog')) return;
    if (event.key === 'Escape' && (tool || state.layer.selected)) setTool(null);
    if ((event.key === 'Delete' || event.key === 'Backspace') && state.layer.selected) { event.preventDefault(); erase(); }
  });
  const place = event => { const box = $('plot').getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
  const finish = () => {  // the new drawing is done
    const { layer } = state, item = layer.draft;
    layer.items.push(item);
    saveDrawings();
    setTool(null);
    layer.selected = item;
    renderTools();
  };
  // A box to type a note in, where it will show. Enter or clicking elsewhere keeps it, Escape doesn't; emptied, the note is deleted.
  const typeText = (item, x, y) => {
    const { layer } = state, { items } = layer, input = Object.assign(document.createElement('input'), { value: item.text, maxLength: 200 });
    input.setAttribute('aria-label', 'Note on the chart');
    Object.assign(input.style, { position: 'absolute', left: `${x}px`, top: `${y - 12}px`, zIndex: 5, font: TEXT_FONT });
    let cancelled = false;
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      cancelled = event.key === 'Escape';
      event.stopPropagation();
      input.blur();
    });
    input.addEventListener('blur', () => {
      input.remove();
      if (cancelled) return;
      const at = items.indexOf(item);
      item.text = input.value.trim();
      if (item.text && at < 0) items.push(item);
      if (item.text) layer.selected = item;  // ready for a colour
      if (!item.text && at >= 0) { items.splice(at, 1); layer.selected = null; }
      saveDrawings();
      renderTools();
    });
    $('plot').parentElement.append(input);
    input.focus();
  };
  $('plot').addEventListener('dblclick', event => {
    const [x, y] = place(event), item = state.layer?.hit(x, y)?.item;
    if (item?.kind === 'text') typeText(item, state.layer.x(item.t1), state.layer.y(item.p1));
  });
  $('plot').addEventListener('pointerdown', event => {
    if (event.button || !event.isPrimary || !state.chart) return;
    const { layer, chart } = state, [x, y] = place(event);
    if (x > chart.timeScale().width() || y > chart.panes()[0].getHeight()) return;  // the axes and the lower panels
    if (tool) {
      const { t, p } = layer.spot(x, y);
      if (tool === 'text') {
        event.preventDefault();  // or the click takes the focus from the box
        setTool(null);
        return typeText({ kind: 'text', t1: t, p1: p, text: '' }, x, y);
      }
      if (layer.draft) Object.assign(layer.draft, { t2: t, p2: p });  // the second click
      else { layer.draft = tool === 'level' ? { kind: tool, price: p } : { kind: tool, t1: t, p1: p, t2: t, p2: p }; grip = { x, y }; }
    } else {
      const hit = layer.hit(x, y);
      layer.selected = hit?.item ?? null;
      grip = hit && { ...hit, x, y, before: { ...hit.item } };
    }
    if (tool || grip) $('plot').setPointerCapture(event.pointerId);
    renderTools();
  }, true);
  $('plot').addEventListener('pointermove', event => {
    const { layer } = state;
    if (!layer || !(layer.draft || grip)) return;
    const [x, y] = place(event), { t, p } = layer.spot(x, y);
    if (p == null) return;
    if (layer.draft) Object.assign(layer.draft, tool === 'level' ? { price: p } : { t2: t, p2: p });
    else if (grip.item.kind === 'level') grip.item.price = p;
    else if (grip.part) Object.assign(grip.item, { [`t${grip.part}`]: t, [`p${grip.part}`]: p });
    else if (grip.item.kind === 'text') {
      const moved = layer.spot(layer.x(grip.before.t1) + x - grip.x, layer.y(grip.before.p1) + y - grip.y);
      Object.assign(grip.item, { t1: moved.t, p1: moved.p });
    } else {
      const [x1, y1, x2, y2] = layer.ends(grip.before), a = layer.spot(x1 + x - grip.x, y1 + y - grip.y), b = layer.spot(x2 + x - grip.x, y2 + y - grip.y);
      Object.assign(grip.item, { t1: a.t, p1: a.p, t2: b.t, p2: b.p });
    }
    layer.refresh();
  }, true);
  $('plot').addEventListener('pointerup', event => {
    const { layer } = state;
    if (!layer) return;
    if (layer.draft) {
      const [x, y] = place(event), moved = !grip || Math.hypot(x - grip.x, y - grip.y) > 4;
      if (tool === 'level' || (moved && (layer.draft.t1 !== layer.draft.t2 || layer.draft.p1 !== layer.draft.p2))) finish();
      else grip = null;  // only a click: the next one sets the other end
    } else if (grip) { grip = null; saveDrawings(); }
  }, true);
  $('plot').addEventListener('pointercancel', () => {
    if (grip?.item) Object.assign(grip.item, grip.before);
    if (tool) setTool(null);
    grip = null;
    state.layer?.refresh();
  }, true);
  // While drawing or moving a line, the chart itself must not pan.
  for (const type of ['mousedown', 'touchstart']) $('plot').addEventListener(type, event => { if (tool || grip) event.stopPropagation(); }, true);

  const renderRanges = () => $('ranges').replaceChildren(...RANGES.map(([key, label]) => {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
    button.setAttribute('aria-pressed', String(key === state.range));
    button.addEventListener('click', () => {
      state.range = key;
      for (const b of $('ranges').children) b.setAttribute('aria-pressed', String(b === button));
      draw(false);
    });
    return button;
  }));
  renderRanges();
  for (const id of ['size', 'style', 'log']) $(id).addEventListener('change', () => draw(true));

  // Beside an ETF's chart: its theme and momentum. `fund` is missing for the benchmark and the sector funds, which are not screened.
  const renderEtf = fund => {
    $('holders').hidden = !fund;
    if (!fund) return;
    const line = node('p'), eligible = fund.status === 'Eligible';
    line.append(eligible ? themeButton(fund) : fund.theme, ' · issuer page: ', tickerCell(fund));
    $('holders').replaceChildren(node('h3', 'This ETF'), line,
      node('p', `${eligible ? bucket(fund.trend ?? {}) ?? 'Too new' : fund.status} · 1M ${signedPercent(fund.trend?.['1m'])} · 3M ${signedPercent(fund.trend?.['3m'])}`, 'note'));
  };

  // Small bar chart: {label, value, text, under, mark (estimate), next (not reported yet), title} per bar. Every bar shows its value.
  const bars = (heading, items) => {
    const box = node('figure', null, 'mini-bars'), row = node('div', null, 'mini-row');
    const spans = barSpans(items.flatMap(b => [b.value, b.mark ?? null]));
    items.forEach((b, i) => {
      const column = node('div', null, b.next ? 'next' : ''), plot = node('div', null, 'mini-plot'), bar = node('i'), at = spans[i * 2], mark = spans[i * 2 + 1];
      column.title = b.title;
      if (at) { bar.style.bottom = `${at.bottom}%`; bar.style.height = `${at.height}%`; bar.className = b.value < 0 ? 'below' : ''; plot.append(bar); }
      if (mark) { const tick = node('b'); tick.style.bottom = `${b.mark < 0 ? mark.bottom : mark.bottom + mark.height}%`; plot.append(tick); }
      column.append(node('span', b.text), plot, node('span', b.label, 'note'));
      if (b.under != null) column.append(b.under);
      row.append(column);
    });
    box.append(node('figcaption', heading), row);
    return box;
  };
  const compact = v => v == null ? '–' : v.toLocaleString('en-US', { notation: 'compact', minimumSignificantDigits: 2, maximumSignificantDigits: 3 });
  const eps = v => Math.abs(v) >= 1000 ? compact(v) : v.toFixed(2);
  const earnings = info => {
    const parts = [node('h4', 'Earnings')];
    if (info.earnings_date) parts.push(node('p', `Next: ${info.earnings_date}${info.earnings_estimated ? ' (estimated)' : ''}`, 'company-earnings'));
    if (info.quarters.length) {
      const quarters = info.quarters.map(q => {
        const gap = q.estimate == null ? null : Math.round((q.eps - q.estimate) * 100) / 100, month = new Date(q.end).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
        const under = node('span', gap == null ? '' : gap ? `${gap > 0 ? '▲' : '▼'} ${eps(Math.abs(gap))}` : 'met', gap > 0 ? 'up' : gap < 0 ? 'down' : 'note');
        return { label: month, value: q.eps, text: eps(q.eps), mark: q.estimate, under, title: `Quarter to ${q.end}: EPS ${q.eps}${q.estimate == null ? '' : `, estimate ${q.estimate}`}`, gap };
      });
      const judged = quarters.filter(q => q.gap != null), beat = judged.filter(q => q.gap > 0).length;
      if (info.eps_estimate != null) quarters.push({ label: 'Next', value: info.eps_estimate, text: eps(info.eps_estimate), next: true, under: node('span', 'estimate', 'note'), title: `Next report: average estimate ${info.eps_estimate}` });
      parts.push(bars(`EPS by quarter${info.eps_currency ? `, ${info.eps_currency}` : ''}${judged.length ? ` · beat estimates ${beat} of ${judged.length}` : ''}`, quarters));
      if (judged.length) parts.push(node('p', '— analyst estimate · ▲▼ beat or missed by', 'note mini-key'));
    }
    const yearly = (key, name) => {
      const years = info.years.filter(y => y[key] != null);
      if (!years.length) return [];
      return [bars(`${name} by year${info.currency ? `, ${info.currency}` : ''}`, years.map((y, i) => {
        const before = years[i - 1]?.[key], growth = before > 0 ? y[key] / before - 1 : null;
        const text = growth == null ? '' : Math.abs(growth) >= 10 ? '>10x' : `${growth > 0 ? '+' : ''}${(growth * 100).toFixed(0)}%`;
        return { label: String(y.year), value: y[key], text: compact(y[key]), under: node('span', text, growth > 0 ? 'up' : growth < 0 ? 'down' : 'note'), title: `${y.year}: ${y[key].toLocaleString('en-US')}` };
      }))];
    };
    const pair = node('div', null, 'mini-pair');
    pair.append(...yearly('revenue', 'Revenue'), ...yearly('profit', 'Net profit'));
    if (pair.children.length) parts.push(pair);
    return parts.length > 1 ? parts : [];  // no heading over nothing
  };

  // The open stock's details: name, sector, one sentence about it, and its earnings.
  const showInfo = async (symbol, etf) => {
    let info;
    try { info = await getJson(`data/info/${encodeURIComponent(symbol)}.json`); } catch { info = null; }
    if (state.key !== symbol) return;  // another stock was opened meanwhile
    const box = $('info');
    box.hidden = false;
    if (!info) return box.replaceChildren(node('h3', 'Company'), node('p', `No details for ${symbol} yet.`, 'note'));
    const parts = [node('h3', info.name ?? symbol)], about = [info.sector, info.industry].filter(Boolean).join(' • ') || info.category;
    if (about) parts.push(node('p', about, 'note'));
    if (info.description) parts.push(node('p', info.description, 'company-about'));
    if (!etf) parts.push(...earnings(info));
    box.replaceChildren(...parts);
  };

  const message = text => { $('main').hidden = true; $('lede').textContent = text; };

  const showStock = async key => {
    state.key = key;
    state.file = null;
    $('holders').hidden = $('info').hidden = true;
    $('holders').replaceChildren();
    $('info').replaceChildren();
    renderWatch();
    message('Loading…');
    try {
      let [charts, holdings] = await Promise.all([loadChartIndex(), loadHoldingsIndex()]);
      const find = () => resolveStock(key, charts?.stocks ?? [], [...holdings.stocks, ...holdings.etfs]);
      if (!find()?.symbol) charts = await loadChartIndex(true);  // it may have been added since this tab was opened
      if (state.key !== key) return;  // another stock was opened meanwhile
      const stock = find();
      state.quotes = new Map((charts?.stocks ?? []).map(({ symbol, last, change, currency, date }) => [symbol, { last, change, currency, date }]));
      renderWatch();
      if (!stock) return message(charts ? `No stock or ETF "${key}" here.` : 'No charts yet. They are added by the next weekday evening update.');
      const holders = holdings.stocks.filter(s => stock.companies.includes(s.company)).flatMap(s => s.funds).sort((a, b) => b.weight - a.weight);
      const etf = holdings.etfs.find(e => e.company === (stock.symbol ?? key));
      $('holders').hidden = false;
      if (etf) renderEtf(holdings.funds.get(etf.company)); else renderHolders($('holders'), stock.name, holders, holdings.funds);
      if (!stock.symbol) {
        return message(charts ? `No chart for ${shortStock(stock.name)}: the last price update didn't include it.` : `No chart for ${shortStock(stock.name)} yet. Charts are added by the next weekday evening update.`);
      }
      const [file] = await Promise.all([getJson(`data/candles/${encodeURIComponent(stock.symbol)}.json`), loadLibrary()]);
      if (state.key !== key) return;
      if (!file) return message(`No chart file for ${stock.symbol}.`);
      state.file = file;
      state.key = stock.symbol;
      history.replaceState(null, '', `#charts/${encodeURIComponent(stock.symbol)}`);  // a readable address instead of a company key
      const [before, now] = file.candles.slice(-2).map(c => c[4]);
      $('lede').textContent = '';
      $('name').textContent = `${etf ? etf.names[0] : shortStock(file.name)} (${file.symbol})`;
      $('name').title = file.name;
      $('price').textContent = now == null ? `${price(before)} ${file.currency}` : `${price(now)} ${file.currency} ${change(now, before)}`;
      $('main').hidden = false;
      renderWatch();
      draw(false);
      showInfo(stock.symbol, etf);
    } catch (error) {
      if (state.key === key) message(`Cannot load the chart: ${error.message}. Reload the page to retry.`);
    }
  };

  // "#charts" alone: the last stock opened, else the first in the watchlist.
  const open = () => {
    const [tab, ...rest] = location.hash.slice(1).split('/');
    if (tab !== 'charts') return;
    let key;
    try { key = decodeURIComponent(rest.join('/')); } catch { key = ''; }
    key ||= state.key ?? watch.lists[watch.active].items[0]?.symbol;
    if (key && (key !== state.key || !state.file)) showStock(key);
  };
  addEventListener('hashchange', open);
  renderWatch();
  renderMenu();
  open();
}
