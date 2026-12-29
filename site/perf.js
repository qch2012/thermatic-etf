// Performance tab (SPEC 6.10): the typed symbols as lines in % over one period. The address is "#perf/AAPL,MSFT", so it can be
// bookmarked. Display only, never scored. Uses app.js, trend.js, stocks.js, charts.js and indicators.js, which load first.
const PERF_MAX = 10;
const PERF_PRESETS = [
  ['5d', '5 Days', 5, true],
  ['1m', '1 Month', 30, false],
  ['2m', '2 Months', 61, false],
  ['3m', '3 Months', 91, false],
  ['6m', '6 Months', 182, false],
  ['ytd', 'Year to Date', null, false],
  ['1y', '1 Year', 365, false],
  ['2y', '2 Years', 730, false],
  ['3y', '3 Years', 1095, false],
  ['5y', '5 Years', 1826, false],
  ['max', 'All History', null, false],
];

// "aapl, MSFT aapl" -> ['AAPL', 'MSFT']
const parseSymbols = text => [...new Set(text.toUpperCase().split(/[\s,]+/).filter(Boolean))];

// Candle lists cut to compare: all start on the same day, the period's start or the youngest one's first candle if that is later,
// each at its last close on or before it.
function compareLines(lists, start) {
  const from = lists.reduce((day, candles) => candles[0][0] > day ? candles[0][0] : day, start);
  return lists.map(candles => candles.slice(Math.max(0, candles.findLastIndex(c => c[0] <= from))));
}

// The drag bar's window [first, last] day, as places on the chart's `count` days, after moving one grip by `by` days.
function moveWindow([from, to], grip, by, count) {
  const keep = (v, low, high) => Math.min(high, Math.max(low, v));
  if (grip === 'start') return [keep(from + by, 0, to - 1), to];
  if (grip === 'end') return [from, keep(to + by, from + 1, count - 1)];
  const step = keep(by, -from, count - 1 - to);
  return [from + step, to + step];
}

// Set the drag bar's window to an exact number of trading days, anchored at the right end (shifting right if needed).
function daysWindow([, to], days, count) {
  const last = Math.max(0, count - 1);
  if (last === 0) return [0, 0];
  const span = Math.min(last, Math.max(1, Math.round(days)));
  const end = Math.max(span, Math.min(last, to));
  return [end - span, end];
}

// Shift an ISO date (YYYY-MM-DD) by `deltaDays` calendar days in UTC.
function shiftIsoDate(iso, deltaDays) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

// Set the drag bar's window to a named preset timeframe, anchored at `dates[to]`.
function timeframeWindow(dates, to, key) {
  const last = Math.max(0, dates.length - 1);
  if (last === 0) return [0, 0];
  if (key === 'max') return [0, last];
  const preset = PERF_PRESETS.find(p => p[0] === key);
  if (!preset) return [0, last];
  const [, , amount, trading] = preset;
  const endIdx = Math.min(last, Math.max(1, to));
  if (trading) return daysWindow([0, endIdx], amount, dates.length);
  const endIso = dates[endIdx];
  const startIso = key === 'ytd' ? `${endIso.slice(0, 4)}-01-01` : shiftIsoDate(endIso, -amount);
  let fromIdx = dates.findLastIndex(d => d <= startIso);
  if (fromIdx < 0) fromIdx = 0;
  if (fromIdx >= endIdx) fromIdx = Math.max(0, endIdx - 1);
  if (fromIdx === 0 && startIso < dates[0] && amount) {
    const targetEnd = shiftIsoDate(dates[0], amount);
    const forward = dates.findIndex(d => d >= targetEnd);
    return [0, forward === -1 ? last : Math.max(endIdx, forward)];
  }
  return [fromIdx, endIdx];
}

// Percentage scale { min, max, ticks } for the histogram Y-axis, strictly bounded to [min(0, stocks), max(0, stocks)].
function histogramScale(values) {
  const known = values.filter(v => v != null && Number.isFinite(v));
  const min = Math.min(0, ...known), max = Math.max(0, ...known);
  const range = max - min;
  if (range === 0) return { min: -0.05, max: 0.05, ticks: [-0.05, 0, 0.05] };
  const rough = range / 5;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const norm = rough / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = nice * mag;
  const clean = v => Math.round(v * 1e6) / 1e6;
  const ticks = [];
  const start = Math.ceil(min / step - 1e-9) * step;
  for (let v = start; v <= max + 1e-9; v += step) {
    const c = clean(v);
    if (c >= min - 1e-9 && c <= max + 1e-9) ticks.push(c);
  }
  if (!ticks.some(t => Math.abs(t) < 1e-6)) ticks.push(0);
  ticks.sort((a, b) => a - b);
  return { min, max, ticks };
}

// Slice one series's {time, value} points to [fromDate, toDate] and rebase to 0% at its close on (or last close on/before) `fromDate`.
function rebaseLine(data, fromDate, toDate = null) {
  const anchorPoint = data.findLast(d => d.time <= fromDate) ?? data.find(d => d.time >= fromDate);
  const base = anchorPoint?.value;
  const out = [];
  if (!base) return out;
  for (const d of data) {
    if (d.time < fromDate) continue;
    if (toDate && d.time > toDate) break;
    out.push({ time: d.time, value: (d.value - base) / base * 100 });
  }
  if (!out.length || out[0].time > fromDate) {
    out.unshift({ time: fromDate, value: 0 });
  }
  return out;
}

const PERF_DEFAULT_GROUPS = [
  { name: 'Themes', symbols: ['SMH', 'ITA', 'URA', 'CIBR', 'BOTZ', 'DTCR'] },
  { name: 'Semiconductors', symbols: ['SMH', 'SOXX', 'SOXQ'] },
  { name: 'Defense & Aerospace', symbols: ['ITA', 'SHLD', 'PPA', 'XAR'] },
  { name: 'Nuclear & Power', symbols: ['URA', 'URNM', 'NUKZ', 'GRID', 'POWR'] },
  { name: 'AI, Robotics & Cyber', symbols: ['AIQ', 'ARTY', 'BOTZ', 'ROBO', 'CIBR', 'HACK', 'BUG'] },
  { name: 'Defensive Sectors', symbols: ['XLU', 'XLV', 'XLP', 'XLRE'] },
];

// Validate a persisted list of { name, symbols } groups, falling back to defaults when invalid.
function normalizeGroups(raw, fallback = PERF_DEFAULT_GROUPS) {
  if (!Array.isArray(raw)) return fallback.map(g => ({ name: g.name, symbols: [...g.symbols] }));
  const clean = raw
    .filter(g => g && typeof g.name === 'string' && g.name.trim() && Array.isArray(g.symbols))
    .map(g => ({ name: g.name.trim(), symbols: parseSymbols(g.symbols.join(',')) }))
    .filter(g => g.symbols.length > 0);
  return clean;
}

// Create (index == null or < 0) or update (index >= 0) a watchlist group.
function upsertGroup(groups, index, name, symbolsText) {
  const cleanName = String(name || '').trim();
  const symbols = parseSymbols(String(symbolsText || ''));
  if (!cleanName || !symbols.length) return { groups: [...groups], index: -1 };
  const next = groups.map(g => ({ name: g.name, symbols: [...g.symbols] }));
  if (index != null && index >= 0 && index < next.length) {
    next[index] = { name: cleanName, symbols };
    return { groups: next, index };
  }
  next.push({ name: cleanName, symbols });
  return { groups: next, index: next.length - 1 };
}

// Delete a watchlist group by index.
function deleteGroup(groups, index) {
  if (index == null || index < 0 || index >= groups.length) return [...groups];
  return groups.filter((_, i) => i !== index);
}

// Find the index of a group whose symbol list matches `symbols` exactly (case-insensitive order-preserving).
function matchGroupIndex(groups, symbols) {
  const key = parseSymbols(Array.isArray(symbols) ? symbols.join(',') : String(symbols || '')).join(',');
  if (!key) return -1;
  return groups.findIndex(g => g.symbols.join(',') === key);
}

if (typeof module !== 'undefined') {
  module.exports = {
    parseSymbols, compareLines, moveWindow, daysWindow, timeframeWindow, histogramScale, rebaseLine,
    PERF_DEFAULT_GROUPS, normalizeGroups, upsertGroup, deleteGroup, matchGroupIndex,
  };
}

if (typeof document !== 'undefined' && document.getElementById('perf')) {
  const $ = id => document.getElementById(`perf-${id}`);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const state = { range: '1y', view: null, bars: false, dates: [], refresh: null, files: [], hidden: new Set(), chart: null, typed: '', request: 0, groups: [], activeGroup: -1, editingGroup: null };
  try { state.typed = localStorage.getItem('perf') ?? ''; } catch { /* private window */ }
  const loadGroups = () => {
    try {
      const raw = localStorage.getItem('perf-groups');
      return raw ? normalizeGroups(JSON.parse(raw)) : normalizeGroups(null);
    } catch { return normalizeGroups(null); }
  };
  const saveGroups = () => {
    try { localStorage.setItem('perf-groups', JSON.stringify(state.groups)); } catch { /* private window */ }
  };
  state.groups = loadGroups();

  const renderGroups = () => {
    const select = $('group');
    const opts = [Object.assign(node('option', '— Custom —'), { value: '-1' })];
    state.groups.forEach((g, i) => {
      opts.push(Object.assign(node('option', `${g.name} (${g.symbols.length})`), { value: String(i) }));
    });
    select.replaceChildren(...opts);
    select.value = String(state.activeGroup);
    const hasSelected = state.activeGroup >= 0 && state.activeGroup < state.groups.length;
    $('group-edit').disabled = !hasSelected;
    $('group-delete').disabled = !hasSelected;
  };

  const applySymbols = (symbolsText) => {
    state.typed = parseSymbols(symbolsText).join(',');
    const hash = `#perf${state.typed ? `/${state.typed.split(',').map(encodeURIComponent).join(',')}` : ''}`;
    if (!state.typed) try { localStorage.removeItem('perf'); } catch { /* nothing saved */ }
    if (location.hash === hash) load(); else location.hash = hash;
  };

  const openGroupEditor = (index) => {
    state.editingGroup = index;
    const editor = $('group-editor');
    const existing = index != null && index >= 0 ? state.groups[index] : null;
    $('group-name').value = existing ? existing.name : '';
    $('group-symbols').value = existing ? existing.symbols.join(', ') : parseSymbols($('symbols').value || state.typed).join(', ');
    editor.hidden = false;
    $('group-name').focus();
    $('group-name').select();
  };
  const closeGroupEditor = () => {
    state.editingGroup = null;
    $('group-editor').hidden = true;
  };

  const fmtMonthYear = iso => {
    if (!iso) return '';
    const d = new Date(`${iso}T00:00:00Z`);
    return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  };
  const formatAxisPct = v => {
    const pct = v * 100;
    const text = Math.abs(pct) < 1e-6 ? '0' : Math.abs(pct - Math.round(pct)) < 1e-6 ? String(Math.round(pct)) : pct.toFixed(1);
    return `${pct > 1e-6 ? '+' : ''}${text}%`;
  };

  // state.view: the window [first, last] as places in state.dates.
  const periodView = () => timeframeWindow(state.dates, state.dates.length - 1, state.range || '1y');

  // Keep the drag bar and histogram Y-axis flush with the chart's right price scale.
  const syncAxisWidth = () => requestAnimationFrame(() => {
    const w = Math.round(state.chart?.priceScale('right').width() || 0);
    if (w > 0) $('stage').style.setProperty('--perf-y-axis', `${w}px`);
  });

  const show = () => {
    const [from, to] = state.view, last = state.dates.length - 1 || 1;
    const days = to - from;
    const leftPct = from / last * 100, widthPct = days / last * 100;

    const win = $('window');
    win.style.left = `${leftPct}%`;
    win.style.width = `${widthPct}%`;

    const tip = `${state.dates[from]} to ${state.dates[to]} (${days}d) · Right-click for timeframes · Double-click for custom days`;
    for (const grip of win.children) grip.title = tip;

    // Centered day-count badge clamped inside the track so short windows never clip.
    const badge = $('days'), barW = $('bar').clientWidth || 1;
    badge.textContent = `${days}d`;
    const cx = (leftPct + widthPct / 2) / 100 * barW;
    const half = (badge.offsetWidth || 28) / 2;
    badge.style.left = `${Math.max(half + 4, Math.min(barW - half - 4, cx))}px`;

    // Date label row beneath the slider track.
    $('date-min').textContent = fmtMonthYear(state.dates[0]);
    $('date-range').textContent = `${state.dates[from]}  →  ${state.dates[to]}`;
    $('date-max').textContent = fmtMonthYear(state.dates[last]);

    state.refresh?.();
    syncAxisWidth();
  };

  const setView = (view, matchedRange = null) => {
    if (view[0] === state.view[0] && view[1] === state.view[1] && matchedRange === state.range) return;
    state.view = view;
    state.range = matchedRange;
    show();
  };

  const closeMenu = () => { $('menu').hidden = true; };

  // Inline numeric editor directly over the day-count badge (like ibkr-trading/range_slider.js).
  const openCustomDays = () => {
    if (!state.dates.length || !state.view) return;
    closeMenu();
    const bar = $('bar');
    if (bar.querySelector('input.perf-days-edit')) return;
    const badge = $('days');
    const currentDays = Math.max(1, state.view[1] - state.view[0]);
    const input = Object.assign(document.createElement('input'), {
      className: 'perf-days-edit',
      type: 'text',
      inputMode: 'numeric',
      value: String(currentDays),
    });
    input.setAttribute('aria-label', 'Custom trading days');
    input.style.left = badge.style.left || '50%';
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick']) {
      input.addEventListener(type, e => e.stopPropagation());
    }
    badge.style.visibility = 'hidden';
    bar.append(input);
    input.focus();
    input.select();

    let done = false;
    const finish = apply => {
      if (done) return;
      done = true;
      if (apply) {
        const n = parseInt(input.value.replace(/[^\d]/g, ''), 10);
        if (Number.isFinite(n) && n >= 1) {
          setView(daysWindow(state.view, n, state.dates.length));
        }
      }
      input.remove();
      badge.style.visibility = '';
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
  };

  const openTimeframeMenu = (clientX, clientY) => {
    if (!state.dates.length || !state.view) return;
    closeMenu();
    const menu = $('menu');
    menu.replaceChildren(
      ...PERF_PRESETS.map(([key, label]) => {
        const item = Object.assign(node('button', label, key === state.range ? 'active' : ''), { type: 'button', role: 'menuitem' });
        item.addEventListener('click', () => {
          closeMenu();
          const next = timeframeWindow(state.dates, state.view[1], key);
          setView(next, next[1] === state.dates.length - 1 ? key : null);
        });
        return item;
      }),
      node('hr'),
      (() => {
        const customBtn = Object.assign(node('button', 'Custom days…'), { type: 'button', role: 'menuitem' });
        customBtn.addEventListener('click', () => openCustomDays());
        return customBtn;
      })(),
    );
    menu.hidden = false;
    const stageRect = $('stage').getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const x = Math.max(4, Math.min(stageRect.width - menuRect.width - 4, clientX - stageRect.left));
    const y = Math.max(4, Math.min(stageRect.height - menuRect.height - 4, clientY - stageRect.top - menuRect.height));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.querySelector('button')?.focus();
  };

  // StockCharts / ibkr-trading style histogram: zero baseline, % value inside each bar, symbol at outer tip, right Y-axis.
  const renderHistogram = (drawn) => {
    const box = $('columns');
    box.hidden = !state.bars;
    if (!state.bars) return;
    if (!drawn.length) { box.replaceChildren(); return; }

    const { min, max, ticks } = histogramScale(drawn.map(r => r.gain));
    const span = max - min || 1;
    const toPct = v => (v - min) / span * 100;
    const zeroPct = toPct(0);

    const main = node('div', null, 'perf-hist-main');
    const plot = node('div', null, 'perf-hist-plot');
    const canvas = node('div', null, 'perf-hist-canvas');
    const axis = node('div', null, 'perf-hist-axis');
    const axisInner = node('div', null, 'perf-hist-axis-inner');

    for (const t of ticks) {
      const pct = toPct(t);
      const line = node('div', null, Math.abs(t) < 1e-6 ? 'perf-hist-grid perf-hist-zero' : 'perf-hist-grid');
      line.style.bottom = `${pct}%`;
      canvas.append(line);
      const tickLabel = node('span', formatAxisPct(t), Math.abs(t) < 1e-6 ? 'perf-hist-tick perf-hist-zero-label' : 'perf-hist-tick');
      tickLabel.style.bottom = `${pct}%`;
      axisInner.append(tickLabel);
    }

    const barsWrap = node('div', null, 'perf-hist-bars');
    for (const r of drawn) {
      const col = node('div', null, 'perf-hist-col');
      const valPct = toPct(r.gain);
      const isPos = r.gain >= 0;
      const bar = node('div', null, isPos ? 'perf-hist-bar' : 'perf-hist-bar neg');
      const bottomPct = Math.min(zeroPct, valPct);
      const heightPct = Math.max(0.5, Math.abs(valPct - zeroPct));
      bar.style.bottom = `${bottomPct}%`;
      bar.style.height = `${heightPct}%`;
      bar.style.background = r.color;
      bar.title = `${r.symbol} (${r.name}): ${signedPercent(r.gain)}`;

      // % value inside the bar (centered near the zero baseline).
      bar.append(node('span', signedPercent(r.gain), 'perf-hist-val'));

      // Symbol label outside the bar's outer tip (above positive bars, below negative bars).
      const sym = node('div', r.symbol, isPos ? 'perf-hist-sym pos' : 'perf-hist-sym neg');
      sym.style.bottom = `${valPct}%`;

      col.append(bar, sym);
      barsWrap.append(col);
    }

    canvas.append(barsWrap);
    plot.append(canvas);
    axis.append(axisInner);
    main.append(plot, axis);
    box.replaceChildren(main);
  };

  const setViewMode = bars => {
    state.bars = bars;
    $('price').setAttribute('aria-pressed', String(!bars));
    $('histogram').setAttribute('aria-pressed', String(bars));
    state.refresh?.();
    syncAxisWidth();
  };

  const draw = () => {
    state.chart?.remove();
    state.chart = state.refresh = null;
    closeMenu();
    $('legend').replaceChildren();
    $('since').textContent = '';
    $('stage').hidden = !state.files.length;
    if (!state.files.length) return;
    const L = LightweightCharts, items = state.files;
    const chart = state.chart = L.createChart($('plot'), {
      autoSize: true, layout: { background: { type: 'solid', color: '#ffffff' }, textColor: '#334155' },
      grid: { vertLines: { color: '#eef1f5' }, horzLines: { color: '#eef1f5' } }, crosshair: { mode: L.CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#cbd5e1', scaleMargins: { top: 0.04, bottom: 0.04 } },
      timeScale: { borderColor: '#cbd5e1', minBarSpacing: 0.01 },
      localization: {
        locale: 'en-US',
        priceFormatter: v => `${v > 0.005 ? '+' : ''}${v.toFixed(1)}%`,
      },
    });
    // All history from the day the youngest one starts, so the bar can reach any part of it.
    const lines = compareLines(items.map(f => f.candles), '').map((candles, i) => {
      const { symbol, name } = items[i], hidden = state.hidden.has(symbol);
      const color = LINE_COLORS[i % LINE_COLORS.length], dashed = i >= LINE_COLORS.length;  // only 5 colours tell apart
      const series = chart.addSeries(L.LineSeries, { color, lineWidth: 2, lineStyle: dashed ? L.LineStyle.Dashed : L.LineStyle.Solid, visible: !hidden, priceLineVisible: false, title: symbol });
      const data = candles.map(c => ({ time: c[0], value: c[4] }));
      return { symbol, name, series, color, dashed, hidden, data };
    });
    chart.priceScale('right').applyOptions({ mode: L.PriceScaleMode.Normal });
    state.dates = [...new Set(lines.flatMap(l => l.data.map(d => d.time)))].sort();
    state.view = state.range ? periodView() : state.view.map(i => Math.min(i, state.dates.length - 1));
    const mixed = new Set(items.map(f => f.currency)).size > 1;

    // Slice & rebase every visible series to 0% at the left edge of the active window, then fitContent().
    let lastWindowKey = null, zeroLine = null;
    const syncSeriesData = (fromDate, toDate) => {
      const key = `${fromDate}|${toDate}`;
      if (key === lastWindowKey) return;
      lastWindowKey = key;
      for (const line of lines) {
        line.series.setData(line.hidden ? [] : rebaseLine(line.data, fromDate, toDate));
      }
      const host = lines.find(l => !l.hidden) ?? lines[0];
      if (!zeroLine && host) {
        zeroLine = host.series.createPriceLine({ price: 0, color: '#9ca3af', lineWidth: 1, lineStyle: L.LineStyle.Solid, axisLabelVisible: false });
      }
      chart.priceScale('right').applyOptions({ autoScale: true, scaleMargins: { top: 0.04, bottom: 0.04 } });
      chart.timeScale().fitContent();
    };

    let at = null;  // the day under the cursor
    state.refresh = () => {
      const [from, to] = state.view.map(i => state.dates[i]), until = at && at < to ? at : to;
      syncSeriesData(from, to);
      const rows = lines.map(line => {
        const base = (line.data.findLast(d => d.time <= from) ?? line.data.find(d => d.time >= from))?.value;
        const now = line.data.findLast(d => d.time <= until)?.value;
        return { ...line, gain: base && now != null ? now / base - 1 : null };
      });
      $('since').textContent = `% change ${from} to ${until}${mixed ? ', each in its own currency' : ''}`;
      const sorted = sortWatch(rows, 'gain', true);
      $('legend').replaceChildren(...sorted.map(({ symbol, name, color, dashed, hidden, gain }) => {
        const li = node('li', null, hidden ? 'off' : ''), swatch = node('i');
        swatch.style.borderTop = `3px ${dashed ? 'dashed' : 'solid'} ${color}`;
        const button = Object.assign(node('button', symbol, 'chart-link'), { type: 'button', title: `${hidden ? 'Show' : 'Hide'} ${name}` });
        button.setAttribute('aria-pressed', String(!hidden));
        button.addEventListener('click', () => { if (!state.hidden.delete(symbol)) state.hidden.add(symbol); draw(); });
        li.append(swatch, button, node('b', signedPercent(gain), gain > 0 ? 'up' : gain < 0 ? 'down' : ''));
        return li;
      }));
      renderHistogram(sorted.filter(r => !r.hidden && r.gain != null));
    };
    chart.subscribeCrosshairMove(event => { const day = event.point && event.time ? event.time : null; if (day !== at) { at = day; state.refresh(); } });
    show();
    $('plot').setAttribute('aria-label', `Performance of ${items.map(f => f.symbol).join(', ')} in percent`);
  };

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      syncAxisWidth();
      if (state.dates.length && state.view) show();
    }).observe($('plot'));
  }

  // The bar: drag an end to resize the window, the middle to slide it, or click the track to jump nearest edge.
  let drag = null;
  for (const grip of $('window').children) {
    const name = grip.dataset.grip;
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.stopPropagation();
      closeMenu();
      drag = { x: event.clientX, view: state.view, grip: name, moved: false };
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove', event => {
      if (!drag) return;
      const dx = event.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 3) return;
      drag.moved = true;
      const days = Math.round(dx / $('bar').clientWidth * (state.dates.length - 1));
      setView(moveWindow(drag.view, drag.grip, days, state.dates.length));
    });
    for (const type of ['pointerup', 'pointercancel']) grip.addEventListener(type, () => { drag = null; });
    grip.addEventListener('keydown', event => {
      const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (by) { event.preventDefault(); setView(moveWindow(state.view, name, by * (event.shiftKey ? 21 : 1), state.dates.length)); }
    });
  }

  // Click empty track: jump nearest handle to cursor.
  $('bar').addEventListener('pointerdown', event => {
    if (event.button !== 0 || !state.dates.length || !state.view) return;
    if ($('window').contains(event.target) || event.target === $('days')) return;
    closeMenu();
    const rect = $('bar').getBoundingClientRect();
    const idx = Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * (state.dates.length - 1));
    const [from, to] = state.view;
    const targetGrip = Math.abs(idx - from) <= Math.abs(idx - to) ? 'start' : 'end';
    setView(moveWindow(state.view, targetGrip, idx - (targetGrip === 'start' ? from : to), state.dates.length));
  });

  // Right-click dragbar: timeframe preset menu. Double-click dragbar (or click badge): custom trading days.
  $('bar').addEventListener('contextmenu', event => {
    event.preventDefault();
    openTimeframeMenu(event.clientX, event.clientY);
  });
  $('bar').addEventListener('dblclick', event => {
    event.preventDefault();
    openCustomDays();
  });
  $('days').addEventListener('pointerdown', e => e.stopPropagation());
  $('days').addEventListener('click', e => { e.stopPropagation(); openCustomDays(); });

  document.addEventListener('pointerdown', event => {
    if (!$('menu').hidden && !$('menu').contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (!$('menu').hidden) closeMenu();
      if (!$('group-editor').hidden) closeGroupEditor();
    }
  });

  // Watchlist group dropdown + New / Edit / Delete.
  $('group').addEventListener('change', () => {
    closeGroupEditor();
    const idx = Number($('group').value);
    state.activeGroup = idx;
    renderGroups();
    if (idx >= 0 && state.groups[idx]) applySymbols(state.groups[idx].symbols.join(','));
  });
  $('group-new').addEventListener('click', () => openGroupEditor(-1));
  $('group-edit').addEventListener('click', () => {
    if (state.activeGroup >= 0) openGroupEditor(state.activeGroup);
  });
  $('group-delete').addEventListener('click', () => {
    const idx = state.activeGroup;
    if (idx < 0 || idx >= state.groups.length) return;
    const group = state.groups[idx];
    if (!confirm(`Delete watchlist group "${group.name}"?`)) return;
    closeGroupEditor();
    state.groups = deleteGroup(state.groups, idx);
    saveGroups();
    state.activeGroup = state.groups.length ? Math.min(idx, state.groups.length - 1) : -1;
    renderGroups();
    if (state.activeGroup >= 0) applySymbols(state.groups[state.activeGroup].symbols.join(','));
  });
  $('group-editor').addEventListener('submit', event => {
    event.preventDefault();
    const res = upsertGroup(state.groups, state.editingGroup, $('group-name').value, $('group-symbols').value);
    if (res.index < 0) return;
    state.groups = res.groups;
    state.activeGroup = res.index;
    saveGroups();
    closeGroupEditor();
    renderGroups();
    applySymbols(state.groups[state.activeGroup].symbols.join(','));
  });
  $('group-cancel').addEventListener('click', closeGroupEditor);

  // Left-of-bar symbol toggles: Show price (line) and Show histogram.
  $('price').addEventListener('click', () => setViewMode(false));
  $('histogram').addEventListener('click', () => setViewMode(true));

  const load = async () => {
    const request = ++state.request, all = parseSymbols(state.typed), symbols = all.slice(0, PERF_MAX);
    $('symbols').value = all.join(', ');
    $('note').textContent = symbols.length ? 'Loading…' : '';
    const [files] = await Promise.all([
      Promise.all(symbols.map(s => getJson(`data/candles/${encodeURIComponent(s)}.json`).catch(() => null))),
      symbols.length ? loadLibrary() : null,
    ]).catch(() => [null]);
    if (request !== state.request) return;  // the box changed meanwhile
    if (!files) { $('note').textContent = 'Cannot load the chart. Press Show to retry.'; return; }
    state.files = files.filter(f => f?.candles.length);
    const missing = symbols.filter((s, i) => !files[i]?.candles.length);
    $('note').textContent = [
      missing.length ? `No chart for ${missing.join(', ')}.` : '',
      all.length > PERF_MAX ? `Only the first ${PERF_MAX} are shown.` : '',
    ].filter(Boolean).join(' ');
    draw();
  };

  // The address holds the list, so Back, reload and bookmarks work. "#perf" alone: the last list, else first group.
  const open = () => {
    const [tab, ...rest] = location.hash.slice(1).split('/');
    if (tab !== 'perf') return;
    let text = '';
    try { text = decodeURIComponent(rest.join('/')); } catch { /* a broken address: the last list */ }
    if (text) state.typed = text;
    else if (!state.typed && state.groups.length) state.typed = state.groups[0].symbols.join(',');
    state.activeGroup = matchGroupIndex(state.groups, state.typed);
    renderGroups();
    try { localStorage.setItem('perf', state.typed); } catch { /* kept until the page closes */ }
    load();
  };
  $('form').addEventListener('submit', event => {
    event.preventDefault();
    applySymbols($('symbols').value);
  });
  renderGroups();
  addEventListener('hashchange', open);
  open();
}
