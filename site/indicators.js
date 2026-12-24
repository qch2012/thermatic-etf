// The Charts tab's built-in indicators (SPEC 6.9). Each one's draw() returns the same kind of result as a Pine script, so pine.js draws both.
// Used by charts.js; loads after pine.js. Three more, adapted from published scripts under their own licences, are in vendor/.

// The calculations return one value per input, null until there are enough.
function sma(values, n) {
  let sum = 0;
  return values.map((v, i) => {
    sum += v - (i >= n ? values[i - n] : 0);
    return i >= n - 1 ? sum / n : null;
  });
}

// Starts from the mean of the first n values, like most chart tools. Leading nulls are skipped.
function ema(values, n, weight = 2 / (n + 1)) {
  const first = values.findIndex(v => v != null), out = values.map(() => null);
  if (first < 0 || values.length < first + n) return out;
  let last = values.slice(first, first + n).reduce((a, b) => a + b) / n;
  out[first + n - 1] = last;
  for (let i = first + n; i < values.length; i++) out[i] = last += (values[i] - last) * weight;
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

function macd(values, fast = 12, slow = 26, smooth = 9) {
  const quick = ema(values, fast), calm = ema(values, slow);
  const line = values.map((_, i) => quick[i] == null || calm[i] == null ? null : quick[i] - calm[i]), signal = ema(line, smooth);
  return { line, signal, bars: line.map((v, i) => signal[i] == null ? null : v - signal[i]) };
}

// Average true range (Wilder).
const atr = (candles, n) => ema(candles.map(([, , high, low], i) => {
  const before = candles[i - 1]?.[4];
  return before == null ? high - low : Math.max(high - low, Math.abs(high - before), Math.abs(low - before));
}), n, 1 / n);

// f(the last n values) for every candle.
const rolling = (values, n, f) => values.map((_, i) => i < n - 1 ? null : f(values.slice(i - n + 1, i + 1)));
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const deviation = values => { const m = mean(values); return Math.sqrt(mean(values.map(v => (v - m) ** 2))); };

const CHART_UP = '#1b7f4b', CHART_DOWN = '#c0392b', CHART_BLUE = '#00599b', CHART_ORANGE = '#c2570c', CHART_GREY = '#7d8a96';
const LINE_COLORS = ['#7a3db8', '#0b8a8f', '#b8860b', '#c2185b', '#4a6b12'];  // several EMAs stay apart

const result = (overlay, parts) => ({ overlay, plots: [], hlines: [], shapes: [], chars: [], arrows: [], bgcolors: [], barcolors: [], fills: [], drawings: [], candles: [], plotbars: [], ...parts });
const plotOf = (title, values, color, more) => ({ title, values, color, colors: null, style: 'line', linewidth: 2, offset: 0, histbase: 0, trackprice: false, forceOverlay: false, ...more });
const levelOf = price => ({ price, color: CHART_GREY, linewidth: 1, linestyle: 'dashed' });
const upDown = candles => candles.map(c => `${c[4] >= c[1] ? CHART_UP : CHART_DOWN}55`);

// A straight line through log(close), i.e. steady percentage growth, and `sigma` deviations either side.
function logChannel(closes, lookback, sigma) {
  const n = lookback > 1 && lookback < closes.length ? lookback : closes.length, from = closes.length - n;
  const logs = closes.slice(from).map(Math.log), mx = (n - 1) / 2, my = mean(logs);
  let xy = 0, xx = 0;
  logs.forEach((y, x) => { xy += (x - mx) * (y - my); xx += (x - mx) ** 2; });
  const slope = xx ? xy / xx : 0, fit = x => my + slope * (x - mx);
  const band = n > 1 ? sigma * Math.sqrt(logs.reduce((sum, y, x) => sum + (y - fit(x)) ** 2, 0) / (n - 1)) : 0;
  return [0, band, -band].map(shift => closes.map((_, i) => i < from ? null : Math.exp(fit(i - from) + shift)));
}

// Momentum Score: 0-100 from 13 yes/no checks. Periods are candles: 252 = a year of daily candles. `benchmark`: SPY's candles of the same size.
// Checks after @Jimmy_trader's TradingView indicator.
function momentumScore(candles, benchmark) {
  const YEAR = 252;
  if (candles.length <= YEAR) throw new Error(`needs ${YEAR + 1} candles, this has ${candles.length}`);
  if (!benchmark?.length) throw new Error('no S&P 500 prices (SPY) yet to compare with');
  const [, opens, highs, lows, closes, volumes] = [0, 1, 2, 3, 4, 5].map(k => candles.map(c => c[k]));
  let at = -1;  // the benchmark's last candle on or before each date
  const market = candles.map(([date]) => { while (benchmark[at + 1]?.[0] <= date) at++; return benchmark[at]?.[4] ?? null; });
  const gain = (values, n) => values.map((v, i) => v == null || values[i - n] == null ? null : (v / values[i - n] - 1) * 100);
  const [e13, e20, e50, e65, e200] = [13, 20, 50, 65, 200].map(n => ema(closes, n));
  const [m3, m6, m9, m12] = [63, 126, 189, YEAR].map(n => gain(closes, n)), market3 = gain(market, 63), market12 = gain(market, YEAR);
  const top = rolling(highs, YEAR, v => Math.max(...v)), range = atr(candles, 20);
  const up = rolling(volumes.map((v, i) => closes[i] >= opens[i] ? v : 0), 20, mean), down = rolling(volumes.map((v, i) => closes[i] < opens[i] ? v : 0), 20, mean);
  const daily = rolling(candles.map((_, i) => (highs[i] - lows[i]) / closes[i] * 100), 20, mean);
  const signed = v => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`, two = v => v.toFixed(2);
  const checks = i => {
    if (m12[i] == null || market12[i] == null) return null;
    const c = closes[i], year = m12[i] - market12[i], quarter = m3[i] - market3[i], below = (c / top[i] - 1) * 100, mix = 0.4 * m3[i] + 0.2 * (m6[i] + m9[i] + m12[i]), trend = e13[i] / e65[i] * 100;
    return [
      ['Above 20 EMA', 6, c > e20[i], two(e20[i])], ['Above 50 EMA', 8, c > e50[i], two(e50[i])], ['Above 200 EMA', 9, c > e200[i], two(e200[i])],
      ['EMAs stacked 20 > 50 > 200', 9, e20[i] > e50[i] && e50[i] > e200[i], ''],
      ['Ahead of S&P 500, 1 year', 11, year > 0, signed(year)], ['Ahead of S&P 500, 3 months', 8, quarter > 0, signed(quarter)],
      ['Within 25% of 1-year high', 8, below >= -25, signed(below)], ['Within 1 ATR of 1-year high', 8, top[i] - c <= range[i], `${two(top[i] - c)} vs ${two(range[i])}`],
      ['More up than down volume', 6, up[i] > down[i], ''], ['Up over 6 months', 4, m6[i] > 0, signed(m6[i])], ['Mixed 3 to 12 month return up', 9, mix > 0, signed(mix)],
      ['13 / 65 EMA at 108 or more', 8, trend >= 108, trend.toFixed(1)], ['Daily range 2% or more', 6, daily[i] >= 2, `${two(daily[i])}%`],
    ];
  };
  const all = candles.map((_, i) => checks(i));
  return { scores: all.map(rows => rows && rows.reduce((sum, [, weight, ok]) => sum + (ok ? weight : 0), 0)), last: all.at(-1) };
}

// The menu. params: key -> [label, default, lowest, highest, step]. draw(candles, params, {color, week, benchmark}).
const INDICATORS = [
  { id: 'volume', name: 'Volume', about: 'Shares traded per candle, green when the price closed up and red when down.', params: {},
    draw: candles => result(true, { plots: [plotOf('Volume', candles.map(c => c[5]), null, { style: 'columns', colors: upDown(candles), strip: true })] }) },
  { id: 'averages', name: '50 / 200-day average', about: 'The medium and long trend. On weekly candles it uses 10 and 40 weeks, about the same span.', params: {},
    draw: (candles, _, { week }) => { const closes = candles.map(c => c[4]); return result(true, { plots: [plotOf('50d', sma(closes, week ? 10 : 50), CHART_BLUE), plotOf('200d', sma(closes, week ? 40 : 200), CHART_ORANGE)] }); } },
  { id: 'ema', name: 'EMA', about: 'Exponential moving average: recent candles count more. Add it several times for several periods.', params: { period: ['Period', 20, 1, 500, 1] },
    draw: (candles, { period }, { color }) => result(true, { plots: [plotOf('EMA', ema(candles.map(c => c[4]), period), color)] }) },
  { id: 'bollinger', name: 'Bollinger Bands', about: 'The average price and bands a few standard deviations away. The bands widen when the price swings more.', params: { period: ['Period', 20, 2, 500, 1], width: ['Deviations', 2, 0.1, 10, 0.1] },
    draw: (candles, { period, width }) => {
      const closes = candles.map(c => c[4]), middle = sma(closes, period), spread = rolling(closes, period, deviation);
      const band = sign => middle.map((v, i) => v == null ? null : v + sign * width * spread[i]);
      return result(true, { plots: [plotOf('Middle', middle, CHART_GREY, { linewidth: 1 }), plotOf('Upper', band(1), '#2962ff', { linewidth: 1 }), plotOf('Lower', band(-1), '#2962ff', { linewidth: 1 })],
        fills: [{ a: { kind: 'plot', index: 1 }, b: { kind: 'plot', index: 2 }, color: '#2962ff12' }] });
    } },
  { id: 'channel', name: 'Log regression channel', about: 'The steady-growth line that fits the closes best, with bands. Shows whether the price is high or low against its own trend. It is refitted with every new candle, so past lines move.', params: { lookback: ['Candles (0 = all)', 0, 0, 5000, 1], width: ['Deviations', 2, 0.1, 10, 0.1] },
    draw: (candles, { lookback, width }) => {
      const [middle, upper, lower] = logChannel(candles.map(c => c[4]), lookback, width);
      return result(true, { plots: [plotOf('Middle', middle, '#6a4c93'), plotOf('Upper', upper, '#6a4c93', { linewidth: 1 }), plotOf('Lower', lower, '#6a4c93', { linewidth: 1 })] });
    } },
  { id: 'rsi', name: 'RSI', about: '0 to 100, from the average gain and loss. Lines at 30 and 70 mark a fall or rise that may be stretched.', params: { period: ['Period', 14, 2, 500, 1] },
    draw: (candles, { period }) => result(false, { plots: [plotOf('RSI', rsi(candles.map(c => c[4]), period), '#8e1b57')], hlines: [levelOf(30), levelOf(70)] }) },
  { id: 'macd', name: 'MACD', about: 'A fast average minus a slow one, with a signal line. Bars shrink when a move is losing pace.', params: { fast: ['Fast', 12, 1, 500, 1], slow: ['Slow', 26, 2, 500, 1], signal: ['Signal', 9, 1, 500, 1] },
    draw: (candles, { fast, slow, signal }) => {
      const m = macd(candles.map(c => c[4]), fast, slow, signal);
      return result(false, { plots: [plotOf('Gap', m.bars, null, { style: 'histogram', colors: m.bars.map(v => v >= 0 ? `${CHART_UP}88` : `${CHART_DOWN}88`) }), plotOf('MACD', m.line, CHART_BLUE), plotOf('Signal', m.signal, CHART_ORANGE)] });
    } },
  { id: 'momentum', name: 'Momentum Score', about: '0 to 100 from 13 yes/no checks: trend, strength against the S&P 500, distance from the high, volume and range. 80 or more is strong, 60 to 79 developing. The checks are listed in the box on the chart. Needs a year of daily candles.', params: {}, benchmark: true,
    draw: (candles, _, { benchmark }) => {
      const { scores, last } = momentumScore(candles, benchmark), score = scores.at(-1);
      return result(false, { plots: [plotOf('Score', scores, '#6a4c93')], hlines: [levelOf(60), levelOf(80)],
        table: last && { title: `Momentum Score ${score}: ${score >= 80 ? 'strong' : score >= 60 ? 'developing' : 'weak'}, ${last.filter(r => r[2]).length} of 13`, rows: last.map(([label, weight, ok, value]) => [`${ok ? '✓' : '✗'} ${label}`, value, `${ok ? weight : 0}/${weight}`]) } });
    } },
];

if (typeof module !== 'undefined') module.exports = { sma, ema, rsi, macd, atr, logChannel, momentumScore, INDICATORS };
