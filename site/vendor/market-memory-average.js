/* "Market Memory Average (Zeiierman)" (c) Zeiierman, published on TradingView.
 * Licensed CC BY-NC-SA 4.0, https://creativecommons.org/licenses/by-nc-sa/4.0/: this file too. Non-commercial use only.
 * Changes: rewritten in JavaScript, other colours; the line starts as soon as there are enough past candles to compare with.
 * Uses rsi, atr, sma and result from indicators.js. */
function marketMemory(candles, p) {
  const closes = candles.map(c => c[4]), volumes = candles.map(c => c[5]), end = candles.length - 1;
  const change = n => closes.map((v, i) => i < n ? null : (v / closes[i - n] - 1) * 100);
  const strength = rsi(closes, p.rsi), range = atr(candles, p.atr), usual = sma(volumes, p.volume), momentum = change(5);
  // Each candle's state, scaled so that a distance of 1 is alike in every feature.
  const scaled = [change(1).map(v => v == null ? null : v / 2), change(3).map(v => v == null ? null : v / 4), momentum.map(v => v == null ? null : v / 6),
    strength.map(v => v == null ? null : v / 50), range.map((v, i) => v == null ? null : v / closes[i] * 50), usual.map((v, i) => v == null ? null : (v ? volumes[i] / v : 1) / 1.5)];
  const states = candles.map((_, i) => { const s = scaled.map(f => f[i]); return s.includes(null) ? null : s; });
  let matches = [], smooth = null;
  const line = states.map((now, i) => {
    const found = [], scan = Math.min(p.scan, i - p.pattern - 1);
    if (now) {
      for (let j = i - p.pattern - 1; j >= i - scan; j--) {
        if (states[j]) found.push({ j, likeness: 100 * Math.exp(-p.sensitivity * now.reduce((sum, v, k) => sum + Math.abs(v - states[j][k]), 0)) });
      }
    }
    if (found.length >= p.matches && scan > p.pattern) {
      const best = found.sort((a, b) => b.likeness - a.likeness).slice(0, p.matches), total = best.reduce((sum, m) => sum + m.likeness, 0);
      if (total) {
        const value = closes[i] * (1 + best.reduce((sum, m) => sum + momentum[m.j] * m.likeness, 0) / total / 100);
        smooth = smooth == null ? value : smooth + (value - smooth) * 2 / (p.smooth + 1);
        if (i === end) matches = best;
      }
    }
    return smooth;
  });
  const boxes = [];  // overlapping windows are merged
  matches.forEach(({ j, likeness }, rank) => {
    const left = j - p.pattern;
    if (left < 0) return;
    const part = candles.slice(left, j + 1), box = { left, right: j, top: Math.max(...part.map(c => c[2])), bottom: Math.min(...part.map(c => c[3])), direction: Math.sign(momentum[j]), text: `#${rank + 1} ${likeness.toFixed(0)}%` };
    const same = boxes.find(b => box.left <= b.right && box.right >= b.left && box.bottom <= b.top && box.top >= b.bottom);
    if (!same) return boxes.push(box);
    Object.assign(same, { left: Math.min(same.left, left), right: Math.max(same.right, j), top: Math.max(same.top, box.top), bottom: Math.min(same.bottom, box.bottom), direction: same.direction + box.direction, text: `${same.text}\n${box.text}` });
  });
  return { line, boxes };
}

INDICATORS.push({
  id: 'market-memory', name: 'Market Memory Average', credit: 'Zeiierman (CC BY-NC-SA 4.0)',
  about: 'Finds the past candles most like each one (returns, RSI, range, volume) and moves the close by the momentum those had. The line is that value, smoothed: green rising, red falling. Boxes mark the closest matches to the latest candle, with how alike they are.',
  params: { scan: ['Candles searched', 300, 20, 2000, 1], matches: ['Closest matches used', 5, 2, 50, 1], pattern: ['Box length', 10, 3, 100, 1], sensitivity: ['Sensitivity', 1.5, 0.1, 10, 0.1], rsi: ['RSI period', 14, 2, 500, 1], atr: ['ATR period', 14, 2, 500, 1], volume: ['Volume period', 20, 2, 500, 1], smooth: ['Smoothing', 50, 1, 500, 1], slope: ['Slope length', 20, 1, 500, 1] },
  draw: (candles, p) => {
    const { line, boxes } = marketMemory(candles, p), hue = d => d > 0 ? CHART_UP : d < 0 ? CHART_DOWN : CHART_BLUE;
    const colors = line.map((v, i) => line[i - p.slope] == null ? CHART_GREY : hue(v - line[i - p.slope]));
    return result(true, { plots: [plotOf('Memory', line, null, { colors, linewidth: 4 })], drawings: boxes.flatMap(b => [
      { kind: 'box', bar: b.left, state: { left: b.left, right: b.right, top: b.top, bottom: b.bottom, bgcolor: `${hue(b.direction)}18`, border_color: hue(b.direction), border_width: 1 } },
      { kind: 'label', bar: b.left, state: { x: Math.round((b.left + b.right) / 2), y: b.direction >= 0 ? b.bottom : b.top, text: b.text, color: hue(b.direction), textcolor: '#ffffff', style: b.direction >= 0 ? 'label_up' : 'label_down' } }]) });
  },
});
