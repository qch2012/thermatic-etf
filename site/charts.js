// Charts tab (SPEC 6.9): one stock's daily or weekly candles, the starred stocks and the ETFs holding it. The address is
// "#charts/<Yahoo symbol>", so Back and reload work. Display only, never scored. Uses stocks.js and trend.js, which load first.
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

// The indicators return one value per input, null until there are enough.
function sma(values, n) {
  let sum = 0;
  return values.map((v, i) => {
    sum += v - (i >= n ? values[i - n] : 0);
    return i >= n - 1 ? sum / n : null;
  });
}

// Starts from the mean of the first n values, like most chart tools. Leading nulls are skipped.
function ema(values, n) {
  const first = values.findIndex(v => v != null), out = values.map(() => null);
  if (first < 0 || values.length < first + n) return out;
  let last = values.slice(first, first + n).reduce((a, b) => a + b) / n;
  out[first + n - 1] = last;
  for (let i = first + n; i < values.length; i++) out[i] = last += (values[i] - last) * 2 / (n + 1);
  return out;
}

// Wilder's RSI: average gain against average loss.
function rsi(values, n = 14) {
  let gain = 0, loss = 0;
  return values.map((v, i) => {
    if (!i) return null;
    const up = Math.max(v - values[i - 1], 0), down = Math.max(values[i - 1] - v, 0);
    if (i <= n) { gain += up / n; loss += down / n; } else { gain += (up - gain) / n; loss += (down - loss) / n; }
    if (i < n) return null;
    return gain + loss ? 100 * gain / (gain + loss) : 50;
  });
}

function macd(values) {
  const fast = ema(values, 12), slow = ema(values, 26);
  const line = values.map((_, i) => slow[i] == null ? null : fast[i] - slow[i]), signal = ema(line, 9);
  return { line, signal, bars: line.map((v, i) => signal[i] == null ? null : v - signal[i]) };
}

// What an address key means: {symbol, name, companies}, or null. `charts`: candles/index.json stocks; `stocks`: stockIndex().
// A key is a Yahoo symbol or a company key; a company without a price has no symbol.
function resolveStock(key, charts, stocks) {
  const chart = charts.find(c => c.symbol === key) ?? charts.find(c => c.company === key);
  if (chart) return { symbol: chart.symbol, name: chart.name, companies: charts.filter(c => c.symbol === chart.symbol).map(c => c.company) };
  const stock = stocks.find(s => s.company === key);
  return stock ? { symbol: null, name: stock.names[0], companies: [key] } : null;
}

if (typeof module !== 'undefined') module.exports = { weekly, sma, ema, rsi, macd, resolveStock };

if (typeof document !== 'undefined' && document.getElementById('charts')) {
  const $ = id => document.getElementById(`charts-${id}`);
  const RANGES = [...CHART_PERIODS.map(([key, label]) => [key, label]), ['5y', '5Y']];
  const UP = '#1b7f4b', DOWN = '#c0392b', FAST = '#00599b', SLOW = '#c2570c';
  const state = { range: '1y', key: null, file: null, chart: null };

  // Each loads once; a failure can be retried.
  const once = load => { let saved = null; return () => saved ??= load().catch(error => { saved = null; throw error; }); };
  const getJson = async url => {
    const response = await fetch(url, { cache: 'no-cache' });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  const loadCharts = once(() => getJson('data/candles/index.json'));
  const loadLibrary = once(() => new Promise((resolve, reject) => {  // 200 KB, so only when a chart is opened
    document.head.append(Object.assign(document.createElement('script'), { src: CHART_LIBRARY, onload: resolve, onerror: () => reject(new Error('chart library failed to load')) }));
  }));

  // Starred: [{symbol, name}], in this browser only. Private windows may refuse storage; then the list lasts until the page closes.
  let starred = [];
  try {
    const saved = JSON.parse(localStorage.getItem('starred'));
    if (Array.isArray(saved)) starred = saved.filter(s => typeof s?.symbol === 'string' && typeof s.name === 'string');
  } catch { /* nothing saved */ }
  const renderStarred = () => {
    const symbol = state.file?.symbol, on = starred.some(s => s.symbol === symbol);
    $('star').setAttribute('aria-pressed', String(on));
    $('star').textContent = on ? '★ Starred' : '☆ Star';
    $('starred').replaceChildren(...starred.map(s => {
      const item = document.createElement('li'), link = chartLink(`${s.symbol} · ${shortStock(s.name)}`, s.symbol);
      if (s.symbol === symbol) link.setAttribute('aria-current', 'page');
      item.append(link);
      return item;
    }));
    if (!starred.length) $('starred').append(Object.assign(document.createElement('li'), { className: 'note', textContent: 'Star a stock to keep it here. Saved in this browser only.' }));
  };
  $('star').addEventListener('click', () => {
    const { symbol, name } = state.file;
    starred = starred.some(s => s.symbol === symbol) ? starred.filter(s => s.symbol !== symbol) : [...starred, { symbol, name }];
    try { localStorage.setItem('starred', JSON.stringify(starred)); } catch { /* kept until the page closes */ }
    renderStarred();
  });

  const price = v => v.toLocaleString('en-US', { minimumFractionDigits: v < 1 ? 4 : 2, maximumFractionDigits: v < 1 ? 4 : 2 });
  const change = (now, before) => before ? `${now >= before ? '+' : ''}${((now / before - 1) * 100).toFixed(2)}%` : '';

  // `keepView`: a changed setting keeps the zoom; a new stock or period sets it.
  const draw = keepView => {
    const L = LightweightCharts, week = $('size').value === 'week', view = keepView && state.chart?.timeScale().getVisibleRange();
    state.chart?.remove();
    const candles = week ? weekly(state.file.candles) : state.file.candles, closes = candles.map(c => c[4]), last = closes.at(-1);
    const chart = state.chart = L.createChart($('plot'), {
      autoSize: true, layout: { background: { color: 'transparent' }, textColor: '#4b5563', panes: { separatorColor: '#c9ced6' } },
      grid: { vertLines: { color: '#eceef1' }, horzLines: { color: '#eceef1' } }, crosshair: { mode: L.CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#c9ced6' }, timeScale: { borderColor: '#c9ced6' },
      localization: { locale: 'en-US' },
    });
    const points = (values, extra = () => ({})) => values.flatMap((value, i) => value == null ? [] : [{ time: candles[i][0], value, ...extra(i) }]);
    const line = (values, color, title, pane) => chart.addSeries(L.LineSeries, { color, title, lineWidth: 2, priceLineVisible: false, lastValueVisible: pane > 0, crosshairMarkerVisible: false }, pane).setData(points(values));
    const digits = last < 1 ? 4 : 2;
    const main = chart.addSeries(L.CandlestickSeries, { upColor: UP, wickUpColor: UP, downColor: DOWN, wickDownColor: DOWN, borderVisible: false, priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } });
    main.setData(candles.map(([time, open, high, low, close]) => ({ time, open, high, low, close })));
    main.priceScale().applyOptions({ mode: $('log').checked ? L.PriceScaleMode.Logarithmic : L.PriceScaleMode.Normal });
    if ($('volume').checked) {
      const bars = chart.addSeries(L.HistogramSeries, { priceScaleId: '', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
      bars.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      bars.setData(points(candles.map(c => c[5]), i => ({ color: candles[i][4] >= candles[i][1] ? `${UP}55` : `${DOWN}55` })));
      main.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.22 } });
    }
    if ($('average').checked) {
      line(sma(closes, week ? 10 : 50), FAST, week ? '10w' : '50d', 0);
      line(sma(closes, week ? 40 : 200), SLOW, week ? '40w' : '200d', 0);
    }
    let pane = 0;
    if ($('rsi').checked) {
      const series = chart.addSeries(L.LineSeries, { color: '#8e1b57', title: 'RSI 14', lineWidth: 2, priceLineVisible: false }, ++pane);
      series.setData(points(rsi(closes)));
      for (const level of [30, 70]) series.createPriceLine({ price: level, color: '#7d8a96', lineWidth: 1, lineStyle: L.LineStyle.Dashed, axisLabelVisible: false });
    }
    if ($('macd').checked) {
      const m = macd(closes);
      chart.addSeries(L.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, ++pane).setData(points(m.bars, i => ({ color: m.bars[i] >= 0 ? `${UP}88` : `${DOWN}88` })));
      line(m.line, FAST, 'MACD', pane);
      line(m.signal, SLOW, 'Signal', pane);
    }
    chart.panes().forEach((p, i) => {
      p.setStretchFactor(i ? 1 : 3);
      // The library copies the price scale's settings to the panels below; RSI and MACD need a plain scale, as MACD goes below zero.
      if (i) chart.priceScale('right', i).applyOptions({ mode: L.PriceScaleMode.Normal, scaleMargins: { top: 0.1, bottom: 0.1 } });
    });

    const end = candles.at(-1)[0];
    if (view) chart.timeScale().setVisibleRange(view);
    else if (state.range === '5y') chart.timeScale().fitContent();
    else chart.timeScale().setVisibleRange({ from: periodStart(end, state.range), to: end });

    const values = i => {
      const [date, open, high, low, close, volume] = candles[i];
      $('values').textContent = `${week ? 'Week of ' : ''}${date} · Open ${price(open)} · High ${price(high)} · Low ${price(low)} · Close ${price(close)} ${change(close, candles[i - 1]?.[4])} · Volume ${volume.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })}`;
    };
    values(candles.length - 1);
    chart.subscribeCrosshairMove(event => values(candles[event.logical] && event.point ? event.logical : candles.length - 1));  // logical = position in `candles`

    const from = closes[Math.max(0, candles.findLastIndex(c => c[0] <= periodStart(end, state.range === '5y' ? '1y' : state.range)))];
    $('plot').setAttribute('aria-label', `${week ? 'Weekly' : 'Daily'} candle chart of ${state.file.name}, ${candles[0][0]} to ${end}. Last close ${price(last)} ${state.file.currency}, ${change(last, from)} over ${state.range === '5y' ? '1Y' : RANGES.find(r => r[0] === state.range)[1]}.`);
  };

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
  for (const id of ['size', 'volume', 'average', 'log', 'rsi', 'macd']) $(id).addEventListener('change', () => draw(true));

  const message = text => { $('main').hidden = true; $('lede').textContent = text; };

  const showStock = async key => {
    state.key = key;
    state.file = null;
    $('holders').replaceChildren();
    renderStarred();
    message('Loading…');
    try {
      const [charts, holdings] = await Promise.all([loadCharts(), loadHoldingsIndex()]);
      if (state.key !== key) return;  // another stock was opened meanwhile
      const stock = resolveStock(key, charts?.stocks ?? [], holdings.stocks);
      if (!stock) return message(charts ? `No stock "${key}" in the funds' holdings.` : 'No charts yet. They are added by the next weekday evening update.');
      const holders = holdings.stocks.filter(s => stock.companies.includes(s.company)).flatMap(s => s.funds).sort((a, b) => b.weight - a.weight);
      renderHolders($('holders'), stock.name, holders, holdings.funds);
      if (!stock.symbol) {
        return message(charts ? `No chart for ${shortStock(stock.name)}: Yahoo has no price under a matching company name.` : `No chart for ${shortStock(stock.name)} yet. Charts are added by the next weekday evening update.`);
      }
      const [file] = await Promise.all([getJson(`data/candles/${encodeURIComponent(stock.symbol)}.json`), loadLibrary()]);
      if (state.key !== key) return;
      if (!file) return message(`No chart file for ${stock.symbol}.`);
      state.file = file;
      state.key = stock.symbol;
      history.replaceState(null, '', `#charts/${encodeURIComponent(stock.symbol)}`);  // a readable address instead of a company key
      const [before, now] = file.candles.slice(-2).map(c => c[4]);
      $('lede').textContent = '';
      $('name').textContent = `${shortStock(file.name)} (${file.symbol})`;
      $('name').title = file.name;
      $('price').textContent = now == null ? `${price(before)} ${file.currency}` : `${price(now)} ${file.currency} ${change(now, before)}`;
      $('note').textContent = `Prices to ${file.candles.at(-1)[0]}, in ${file.currency}, adjusted for splits but not dividends.`;
      $('main').hidden = false;
      renderStarred();
      draw(false);
    } catch (error) {
      if (state.key === key) message(`Cannot load the chart: ${error.message}. Reload the page to retry.`);
    }
  };

  // "#charts" alone: the last stock opened, else the first starred one.
  const open = () => {
    const [tab, ...rest] = location.hash.slice(1).split('/');
    if (tab !== 'charts') return;
    let key;
    try { key = decodeURIComponent(rest.join('/')); } catch { key = ''; }
    key ||= state.key ?? starred[0]?.symbol;
    if (key && (key !== state.key || !state.file)) showStock(key);
  };
  addEventListener('hashchange', open);
  renderStarred();
  open();
}
