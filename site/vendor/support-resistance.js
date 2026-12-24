/* "Adaptive S/R Zones [BigBeluga]" (c) BigBeluga, published on TradingView.
 * Licensed CC BY-NC-SA 4.0, https://creativecommons.org/licenses/by-nc-sa/4.0/: this file too. Non-commercial use only.
 * Changes: rewritten in JavaScript, other colours, breaks are marked with triangles.
 * Uses atr and result from indicators.js. */
function supportResistance(candles, p) {
  const highs = candles.map(c => c[2]), lows = candles.map(c => c[3]), closes = candles.map(c => c[4]), n = p.pivot;
  const range = atr(candles, 14).map((v, i) => v || Math.max(closes[i] * 1e-4, 1e-8));
  // A swing: strictly beyond the n candles on both sides, so it is known n candles later.
  const swing = (values, c, sign) => { for (let k = 1; k <= n; k++) if (sign * (values[c] - values[c - k]) <= 0 || sign * (values[c] - values[c + k]) <= 0) return false; return true; };
  let active = [], broken = [], last = null;
  candles.forEach((_, i) => {
    active = active.filter(l => i - l.start <= p.age);
    const c = i - n;
    if (c >= n) {
      for (const [side, values] of [[1, highs], [-1, lows]]) {
        const near = side > 0 ? Math.max(values[c + 1], values[c - 1]) : Math.min(values[c + 1], values[c - 1]), same = active.filter(l => l.side === side);
        if (!swing(values, c, side) || side * (values[c] - near) < p.strength * range[i]) continue;
        if (same.length >= p.levels || same.some(l => Math.abs(l.price - values[c]) < p.merge * range[i])) continue;
        active.push({ side, price: values[c], start: c, half: p.zone * range[i] / 2 });
      }
    }
    const gone = active.filter(l => l.side * (closes[i] - l.price) > p.break * range[i]);
    for (const l of gone) { l.end = i; last = l; broken.push(l); }
    active = active.filter(l => !gone.includes(l));
    broken = broken.slice(Math.max(0, broken.length - p.broken));
  });
  return { active, broken, last };
}

INDICATORS.push({
  id: 'support-resistance', name: 'Support / resistance zones', credit: 'BigBeluga (CC BY-NC-SA 4.0)',
  about: 'Levels at recent swing highs (orange) and lows (teal), each until the price closes beyond it. Older levels are thicker. Broken ones turn grey and dotted, with ▲ where resistance broke and ▼ where support did. The nearest levels are in the box on the chart.',
  params: { pivot: ['Swing length', 5, 2, 100, 1], strength: ['Swing strength, ATR', 0.1, 0, 10, 0.05], age: ['Oldest, candles', 300, 1, 5000, 1], levels: ['Levels per side', 5, 1, 20, 1], merge: ['Merge distance, ATR', 0.5, 0, 10, 0.05], zone: ['Zone width, ATR', 0.25, 0, 10, 0.05], break: ['Break distance, ATR', 0.1, 0, 10, 0.05], broken: ['Broken levels shown', 4, 0, 20, 1] },
  draw: (candles, p) => {
    const { active, broken, last } = supportResistance(candles, p), end = candles.length - 1, close = candles[end][4];
    const drawings = [...active, ...broken].flatMap(l => {
      const live = l.end == null, color = !live ? '#94a3b8' : l.side > 0 ? '#e8590c' : '#0b8a8f', extend = live ? 'right' : 'none';
      return [{ kind: 'box', bar: l.start, state: { left: l.start, right: l.end ?? end, top: l.price + l.half, bottom: l.price - l.half, bgcolor: `${color}1c`, border_color: null, border_width: 0, extend } },
        { kind: 'line', bar: l.start, state: { x1: l.start, y1: l.price, x2: l.end ?? end, y2: l.price, color, width: live ? 1 + Math.round(2 * Math.min(1, (end - l.start) / p.age)) : 1, style: live ? 'solid' : 'dotted', extend } }];
    });
    const breaks = side => { const at = new Set(broken.filter(l => l.side === side).map(l => l.end)); return candles.map((_, i) => at.has(i)); };
    const near = side => active.filter(l => l.side === side && side * (l.price - close) > 0).map(l => l.price).sort((a, b) => side * (a - b))[0];
    const shape = (side, style, location, color, about) => ({ condition: breaks(side), style, location, color, colors: null, text: '', about, offset: 0 });
    return result(true, { drawings, shapes: [shape(1, 'triangleup', 'belowbar', CHART_UP, 'resistance broken'), shape(-1, 'triangledown', 'abovebar', CHART_DOWN, 'support broken')],
      table: { title: 'Support / resistance', rows: [['Nearest resistance', near(1)?.toFixed(2) ?? 'none'], ['Nearest support', near(-1)?.toFixed(2) ?? 'none'],
        ['Last break', last ? `${last.side > 0 ? 'up' : 'down'}, ${candles[last.end][0]}` : 'none'], ['Active levels', String(active.length)]] } });
  },
});
