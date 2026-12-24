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

// What an address key means: {symbol, name, companies}, or null. `charts`: candles/index.json stocks; `stocks`: stockIndex().
// plus etfIndex(). A key is a Yahoo symbol (an ETF's ticker) or a company key; without a price there is no symbol.
function resolveStock(key, charts, stocks) {
  const chart = charts.find(c => c.symbol === key) ?? charts.find(c => c.company === key);
  if (chart) return { symbol: chart.symbol, name: chart.name, companies: charts.filter(c => c.symbol === chart.symbol && c.company).map(c => c.company) };
  const stock = stocks.find(s => s.company === key);
  return stock ? { symbol: null, name: stock.names[0], companies: [key] } : null;
}

if (typeof module !== 'undefined') module.exports = { weekly, resolveStock };

if (typeof document !== 'undefined' && document.getElementById('charts')) {
  const $ = id => document.getElementById(`charts-${id}`);
  const RANGES = [...CHART_PERIODS.map(([key, label]) => [key, label]), ['5y', '5Y']];
  const state = { range: '1y', key: null, file: null, chart: null, layer: null };  // layer: the drawings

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

  // Watchlists: {active, lists: [{name, items: [{symbol, name}]}]}, always at least one list.
  const isText = v => typeof v === 'string';
  const watch = saved('watchlists', w => Array.isArray(w?.lists) && w.lists.length > 0 && w.lists.every(l => isText(l?.name) && Array.isArray(l.items) && l.items.every(s => isText(s?.symbol) && isText(s.name))),
    { active: 0, lists: [{ name: 'My watchlist', items: [] }] });
  if (!watch.lists[watch.active]) watch.active = 0;
  const renderWatch = () => {
    const list = watch.lists[watch.active], symbol = state.file?.symbol, on = list.items.some(s => s.symbol === symbol);
    $('star').setAttribute('aria-pressed', String(on));
    $('star').textContent = on ? `★ In ${list.name}` : `☆ Add to ${list.name}`;
    $('watch').replaceChildren(...watch.lists.map((l, i) => Object.assign(document.createElement('option'), { value: i, textContent: `${l.name} (${l.items.length})` })));
    $('watch').value = watch.active;
    $('watch-delete').disabled = watch.lists.length < 2;
    $('watch-items').replaceChildren(...list.items.map(s => {
      const item = document.createElement('li'), link = chartLink(s.symbol, s.symbol);
      link.append(node('span', shortStock(s.name), 'note'));
      if (s.symbol === symbol) link.setAttribute('aria-current', 'page');
      const remove = Object.assign(node('button', '×'), { type: 'button', title: `Remove ${s.symbol}` });
      remove.setAttribute('aria-label', `Remove ${s.symbol} from ${list.name}`);
      remove.addEventListener('click', () => { list.items = list.items.filter(x => x !== s); changeWatch(); });
      item.append(link, remove);
      return item;
    }));
    if (!list.items.length) $('watch-items').append(node('li', 'Empty. Open a chart and click "Add to".', 'note'));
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
  const changeIndicators = () => { save('indicators', indicators.map(({ id, params, color }) => ({ id, params, color }))); save('scripts', scripts.map(({ code, on }) => ({ code, on }))); renderMenu(); renderChips(); draw(true); };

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
    if (value.startsWith('script:')) scripts[value.slice(7)].on = true;
    else if (Object.keys(d.params).length || !indicators.some(x => x.id === value)) {  // one without settings is needed only once
      const used = indicators.filter(x => x.id === value).map(x => x.color);
      indicators.push({ id: value, params: Object.fromEntries(Object.entries(d.params).map(([k, [, standard]]) => [k, standard])), color: LINE_COLORS.find(x => !used.includes(x)) ?? LINE_COLORS[0] });
    }
    changeIndicators();
    if (d && indicators.filter(x => x.id === value).length > 1) editIndicator(indicators.at(-1));  // a second one is for other settings
  });

  // One chip per indicator on the chart: its name opens the settings, × takes it off.
  const renderChips = () => {
    const chip = (item, name, color, open, remove) => {
      const li = document.createElement('li'), label = Object.assign(node('button', name), { type: 'button', title: 'Settings and explanation' });
      const close = Object.assign(node('button', '×'), { type: 'button', title: `Remove ${name}` });
      close.setAttribute('aria-label', `Remove ${name} from the chart`);
      if (color) label.style.setProperty('--swatch', color);
      label.addEventListener('click', open);
      close.addEventListener('click', remove);
      li.append(label, close);
      if (item.status) li.append(node('span', item.status, 'note'));
      return li;
    };
    $('chips').replaceChildren(...indicators.map(item => {
      const d = builtIn(item.id), values = Object.values(item.params);
      return chip(item, values.length && values.length <= 3 ? `${d.name} ${values.join(', ')}` : d.name, item.id === 'ema' && item.color, () => editIndicator(item), () => { indicators.splice(indicators.indexOf(item), 1); changeIndicators(); });
    }), ...scripts.filter(s => s.on).map(s => chip(s, scriptName(s.code), null, () => editScript(s), () => { s.on = false; changeIndicators(); })));
  };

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
    const tables = [];
    for (const item of [...indicators, ...scripts.filter(s => s.on)]) {
      item.status = '';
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
        const missing = drawScript(L, chart, main, candles, viz, code);
        if (missing.length) item.status = `Not drawn: ${missing.join(', ')}.`;
        if (viz.table) tables.push(viz.table);
      } catch (error) { item.status = error.message; }
      layoutPanes(L, chart);
    }
    renderChips();
    $('tables').replaceChildren(...tables.flatMap(({ title, rows }) => {
      const table = document.createElement('table'), body = table.createTBody();
      for (const cells of rows) { const row = body.insertRow(); for (const text of cells) row.insertCell().textContent = text; }
      return [node('h3', title), table];
    }));
  };

  const price = v => v.toLocaleString('en-US', { minimumFractionDigits: v < 1 ? 4 : 2, maximumFractionDigits: v < 1 ? 4 : 2 });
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
    const candles = week ? weekly(state.file.candles) : state.file.candles, closes = candles.map(c => c[4]), last = closes.at(-1);
    const chart = state.chart = L.createChart($('plot'), {
      autoSize: true, layout: { background: { color: 'transparent' }, textColor: '#4b5563', panes: { separatorColor: '#c9ced6' } },
      grid: { vertLines: { color: '#eceef1' }, horzLines: { color: '#eceef1' } }, crosshair: { mode: L.CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#c9ced6' }, timeScale: { borderColor: '#c9ced6' },
      localization: { locale: 'en-US' },
    });
    const digits = last < 1 ? 4 : 2;
    const main = chart.addSeries(L.CandlestickSeries, { upColor: CHART_UP, wickUpColor: CHART_UP, downColor: CHART_DOWN, wickDownColor: CHART_DOWN, borderVisible: false, priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } });
    main.setData(candles.map(([time, open, high, low, close]) => ({ time, open, high, low, close })));
    main.priceScale().applyOptions({ mode: $('log').checked ? L.PriceScaleMode.Logarithmic : L.PriceScaleMode.Normal });
    state.layer = new DrawingLayer(drawings[state.file.symbol] ??= [], candles.map(c => c[0]), week, price);
    main.attachPrimitive(state.layer);
    renderTools();

    const end = candles.at(-1)[0];
    state.view = view || { from: state.range === '5y' ? candles[0][0] : periodStart(end, state.range), to: end };
    chart.timeScale().setVisibleRange(state.view);

    const values = i => {
      const [date, open, high, low, close, volume] = candles[i];
      $('values').textContent = `${week ? 'Week of ' : ''}${date} · Open ${price(open)} · High ${price(high)} · Low ${price(low)} · Close ${price(close)} ${change(close, candles[i - 1]?.[4])} · Volume ${volume.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })}`;
    };
    values(candles.length - 1);
    chart.subscribeCrosshairMove(event => values(candles[event.logical] && event.point ? event.logical : candles.length - 1));  // logical = position in `candles`

    const from = closes[Math.max(0, candles.findLastIndex(c => c[0] <= periodStart(end, state.range === '5y' ? '1y' : state.range)))];
    $('plot').setAttribute('aria-label', `${week ? 'Weekly' : 'Daily'} candle chart of ${state.file.name}, ${candles[0][0]} to ${end}. Last close ${price(last)} ${state.file.currency}, ${change(last, from)} over ${state.range === '5y' ? '1Y' : RANGES.find(r => r[0] === state.range)[1]}.`);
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
  $('plot').addEventListener('pointerdown', event => {
    if (event.button || !event.isPrimary || !state.chart) return;
    const { layer, chart } = state, [x, y] = place(event);
    if (x > chart.timeScale().width() || y > chart.panes()[0].getHeight()) return;  // the axes and the lower panels
    if (tool) {
      const { t, p } = layer.spot(x, y);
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
    else {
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
  for (const id of ['size', 'log']) $(id).addEventListener('change', () => draw(true));

  // Beside an ETF's chart: its theme and momentum. `fund` is missing for the benchmark and the sector funds, which are not screened.
  const renderEtf = fund => {
    if (!fund) return $('holders').replaceChildren(node('h3', 'This ETF'), node('p', 'Shown for comparison only, not screened.', 'note'));
    const line = node('p'), eligible = fund.status === 'Eligible';
    line.append(eligible ? themeButton(fund) : fund.theme, ' · issuer page: ', tickerCell(fund));
    $('holders').replaceChildren(node('h3', 'This ETF'), line,
      node('p', `${eligible ? bucket(fund.trend ?? {}) ?? 'Too new' : fund.status} · 1M ${signedPercent(fund.trend?.['1m'])} · 3M ${signedPercent(fund.trend?.['3m'])}`, 'note'));
  };

  const message = text => { $('main').hidden = true; $('lede').textContent = text; };

  const showStock = async key => {
    state.key = key;
    state.file = null;
    $('holders').replaceChildren();
    $('tables').replaceChildren();
    renderWatch();
    message('Loading…');
    try {
      const [charts, holdings] = await Promise.all([loadChartIndex(), loadHoldingsIndex()]);
      if (state.key !== key) return;  // another stock was opened meanwhile
      const stock = resolveStock(key, charts?.stocks ?? [], [...holdings.stocks, ...holdings.etfs]);
      if (!stock) return message(charts ? `No stock or ETF "${key}" here.` : 'No charts yet. They are added by the next weekday evening update.');
      const holders = holdings.stocks.filter(s => stock.companies.includes(s.company)).flatMap(s => s.funds).sort((a, b) => b.weight - a.weight);
      const etf = holdings.etfs.find(e => e.company === (stock.symbol ?? key));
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
      $('note').textContent = `Prices to ${file.candles.at(-1)[0]}, in ${file.currency}, adjusted for splits and dividends, so older prices are lower than those paid then.`;
      $('main').hidden = false;
      renderWatch();
      draw(false);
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
  renderChips();
  open();
}
