/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with
 * this file, You can obtain one at https://mozilla.org/MPL/2.0/.
 * "Volume Divergence Indicator" (c) cyatophilum, published on TradingView. Rewritten in JavaScript, with other colours.
 * Uses sma, rolling, deviation, result, plotOf and upDown from indicators.js. */
INDICATORS.push({
  id: 'volume-divergence', name: 'Volume Divergence', credit: 'cyatophilum (MPL 2.0)',
  about: 'Marks where volume disagrees with the price. ▲ bullish: lower lows in price but higher lows in volume, so selling is weakening. ▼ bearish: higher highs in price but lower highs in volume. On the price: a dot where volume is far above (yellow) or below (blue) normal, ◆ where it has stayed above (blue) or below (orange) its average for a while.',
  params: { lookback: ['Price lookback', 20, 1, 500, 1], bull: ['Bull sensitivity', 3, 1, 20, 1], bear: ['Bear sensitivity', 4, 1, 20, 1], period: ['Average period', 20, 2, 500, 1], spike: ['Spike, deviations', 3, 0.1, 10, 0.1], quiet: ['Quiet, deviations', 1, 0.1, 10, 0.1], trend: ['Trend, candles', 5, 1, 100, 1] },
  draw: (candles, p) => {
    const highs = candles.map(c => c[2]), lows = candles.map(c => c[3]), volume = candles.map(c => c[5]), n = p.lookback;
    const low = (values, k) => rolling(values, k, v => Math.min(...v)), high = (values, k) => rolling(values, k, v => Math.max(...v));
    const starts = on => on.map((v, i) => v && !on[i - 1]);
    const long = n * (p.bull + 1), wide = n * (p.bear + 1);
    const [low1, low2, vlow1, vlow2] = [low(lows, n), low(lows, long), low(volume, n), low(volume, long)];
    const [high1, high2, vhigh1, vhigh2] = [high(highs, n), high(highs, wide), high(volume, n), high(volume, wide)];
    const bull = starts(volume.map((_, i) => low2[i] != null && low1[i] === low2[i] && vlow1[i] > vlow2[i]));
    const bear = starts(volume.map((_, i) => high2[i] != null && high1[i] === high2[i] && vhigh1[i] < vhigh2[i]));
    const average = sma(volume, p.period), spread = rolling(volume, p.period, deviation);
    const upper = average.map((v, i) => v == null ? null : v + p.spike * spread[i]), lower = average.map((v, i) => v == null ? null : v - p.quiet * spread[i]);
    const spike = volume.map((v, i) => upper[i - 1] != null && v > upper[i] && volume[i - 1] <= upper[i - 1]);
    const quiet = volume.map((v, i) => lower[i - 1] != null && v < lower[i] && volume[i - 1] >= lower[i - 1]);
    const since = on => { let last = null; return starts(on.map((v, i) => { if (v) last = i; return last != null && i - last > p.trend; })); };
    const strong = since(volume.map((v, i) => average[i] != null && v < average[i])), weak = since(volume.map((v, i) => average[i] != null && v > average[i]));
    const mark = (condition, style, location, color, about, forceOverlay) => ({ condition, style, location, color, colors: null, text: '', about, offset: 0, forceOverlay });
    const colors = upDown(candles).map((c, i) => spike[i] ? '#d4a800' : quiet[i] ? '#1e9bd7' : c);
    return result(false, {
      plots: [plotOf('Volume', volume, null, { style: 'columns', colors, format: 'volume' }), plotOf('', average, CHART_ORANGE, { format: 'volume' }),
        plotOf('', upper, CHART_GREY, { linewidth: 1, format: 'volume' }), plotOf('', lower, CHART_GREY, { linewidth: 1, format: 'volume' })],
      shapes: [mark(bull, 'triangleup', 'belowbar', CHART_UP, 'bullish divergence'), mark(bear, 'triangledown', 'abovebar', CHART_DOWN, 'bearish divergence'),
        mark(spike, 'circle', 'abovebar', '#d4a800', 'volume spike', true), mark(quiet, 'circle', 'belowbar', '#1e9bd7', 'quiet volume', true),
        mark(strong, 'diamond', 'belowbar', CHART_BLUE, 'volume staying high', true), mark(weak, 'diamond', 'abovebar', CHART_ORANGE, 'volume staying low', true)],
    });
  },
});
