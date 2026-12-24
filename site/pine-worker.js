// Runs one Pine script (SPEC 6.9) with Resin, off the page: a script that never ends can be stopped, and it can't touch the page.
// In: {code, candles, week}. Out: {viz} (Resin's drawing data, see its API.md) or {error}.
importScripts('vendor/resin-0.2.2.js');

// Resin ignores delete calls, so scripts that keep only their last few drawings would leave all of them. Mark them instead.
for (const kind of ['label', 'line', 'box']) Resin.rt[kind].delete = drawing => { if (drawing?.state) drawing.state.deleted = 1; };

// Two Resin 0.2.2 functions differ from TradingView's, so they are corrected here. Found by checking 27 common ta.* functions against
// their published formulas on five years of daily prices; the others agreed. Check again when Resin is updated.
const { supertrend, ema } = Resin.rt.ta;
const keltner = (state, high, low, before, value, length, trueRange) => {
  const span = trueRange ? Math.max(high - low, Math.abs(high - before), Math.abs(low - before)) : high - low;
  return [ema(state.ema ??= {}, value, length), ema(state.span ??= {}, span, length)];
};
Resin.rt.ta = {  // replaced as a whole, because its functions are read-only
  ...Resin.rt.ta,
  // The direction was the wrong way round: -1 is an uptrend, 1 a downtrend. The last argument receives [line, direction].
  supertrend: (...args) => { supertrend(...args); args.at(-1)[1] *= -1; },
  // The bands' width is the exponential average of the range, not Wilder's.
  kc: (state, high, low, before, value, length, mult, trueRange = true, result) => {
    const [basis, range] = keltner(state, high, low, before, value, length, trueRange);
    result[0] = Number.isNaN(range) ? NaN : basis; result[1] = basis + mult * range; result[2] = basis - mult * range;
  },
  kcw: (state, high, low, before, value, length, mult, trueRange = true) => {
    const [basis, range] = keltner(state, high, low, before, value, length, trueRange);
    return 200 * mult * range / basis;
  },
};

onmessage = ({ data: { code, candles, week } }) => {
  try {
    const compiled = Resin.transpile(code, { chartTf: week ? 'W' : 'D' });
    if (!compiled.ok) return postMessage({ error: compiled.errors.slice(0, 3).join('; ') });
    const column = i => candles.map(c => c[i]);
    const bars = { open: column(1), high: column(2), low: column(3), close: column(4), volume: column(5), time: candles.map(c => Date.parse(c[0])) };
    postMessage({ viz: Resin.run(compiled, bars).viz });
  } catch (error) {
    postMessage({ error: error.message });
  }
};
