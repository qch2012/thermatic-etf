// The user's own lines on the Charts tab (SPEC 6.9): horizontal lines, trend lines, Fibonacci retracements, % measurements, date and price ranges and text notes. Used by charts.js.
// A drawing is {kind: 'level', price} or {kind: 'trend' | 'fib' | 'measure' | 'range', t1, p1, t2, p2} or {kind: 'text', t1, p1, text, color?}, with dates, so it stays put on weekly candles.
const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const DRAWING_COLOR = '#2962ff', SELECTED_COLOR = '#d9480f', FIB_COLOR = '#9a6700';
const TEXT_FONT = '13px system-ui';
const NEAR = 6;  // px from a line that still hits it

const isDrawing = d => d?.kind === 'level' ? Number.isFinite(d.price)
  : d?.kind === 'text' ? typeof d.text === 'string' && !Number.isNaN(Date.parse(d.t1)) && Number.isFinite(d.p1) && (d.color === undefined || /^#[0-9a-f]{6}$/i.test(d.color))
  : ['trend', 'fib', 'measure', 'range'].includes(d?.kind) && [d.t1, d.t2].every(t => !Number.isNaN(Date.parse(t))) && [d.p1, d.p2].every(Number.isFinite);

// A date's candle number, and back. Past the last candle (or before the first) it counts on: a daily candle takes 1.4 days, as weekends have none.
const DRAWING_DAY = 864e5, dayStep = week => week ? 7 : 1.4;
function candleOf(date, dates, week) {
  const i = dates.findLastIndex(d => d <= date), from = Math.max(i, 0);
  if (i >= 0 && i < dates.length - 1) return i;
  const steps = (Date.parse(date) - Date.parse(dates[from])) / DRAWING_DAY / dayStep(week);
  return from + (week ? Math.floor(steps) : Math.round(steps));
}
function dateOf(i, dates, week) {
  if (dates[i]) return dates[i];
  const from = i < 0 ? 0 : dates.length - 1;
  return new Date(Date.parse(dates[from]) + Math.round((i - from) * dayStep(week)) * DRAWING_DAY).toISOString().slice(0, 10);
}

// Distance from a point to a line piece.
function distance(x, y, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, part = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - x1 - part * dx, y - y1 - part * dy);
}

// The move from the first point of a measurement to the second.
function measureText(d, dates, week, format) {
  const diff = d.p2 - d.p1, sign = diff < 0 ? '-' : '+', candles = candleOf(d.t2, dates, week) - candleOf(d.t1, dates, week);
  return `${sign}${Math.abs(diff / d.p1 * 100).toFixed(2)}%  ${sign}${format(Math.abs(diff))}  ${Math.abs(candles)} ${week ? 'weeks' : 'candles'}`;
}

// The two lines of a date and price range.
function rangeText(d, dates, week, format) {
  const [pct, move, count] = measureText(d, dates, week, format).split('  ');
  const days = Math.round(Math.abs(Date.parse(d.t2) - Date.parse(d.t1)) / DRAWING_DAY);
  return [`${move} (${pct})`, `${count}, ${days} days: ${d.t1} to ${d.t2}`];
}

// Draws them on the price series, as one of its Lightweight Charts "primitives". `draft` is the one being made.
class DrawingLayer {
  constructor(items, dates, week, format) { Object.assign(this, { items, dates, week, format, selected: null, draft: null }); }
  attached({ chart, series, requestUpdate }) { Object.assign(this, { chart, series, refresh: requestUpdate }); }
  x(date) { return this.chart.timeScale().logicalToCoordinate(candleOf(date, this.dates, this.week)); }
  y(price) { return this.series.priceToCoordinate(price); }
  // The date and price at a place on the chart.
  spot(x, y) { return { t: dateOf(Math.round(this.chart.timeScale().coordinateToLogical(x)), this.dates, this.week), p: this.series.coordinateToPrice(y) }; }
  ends(d) { return [this.x(d.t1), this.y(d.p1), this.x(d.t2), this.y(d.p2)]; }
  // What is at a place: {item, part}, part 1 or 2 for an end of the selected drawing, 0 for the whole.
  hit(x, y) {
    if (this.selected && !['level', 'text'].includes(this.selected.kind)) {
      const [x1, y1, x2, y2] = this.ends(this.selected);
      for (const [part, ex, ey] of [[1, x1, y1], [2, x2, y2]]) if (Math.hypot(x - ex, y - ey) <= NEAR + 4) return { item: this.selected, part };
    }
    const item = this.items.findLast(d => {
      if (d.kind === 'level') return Math.abs(this.y(d.price) - y) <= NEAR;
      if (d.kind === 'text') {
        const left = this.x(d.t1), middle = this.y(d.p1);
        return x >= left - NEAR && x <= left + (d.width ?? 0) + NEAR && Math.abs(middle - y) <= 7 + NEAR;
      }
      const [x1, y1, x2, y2] = this.ends(d);
      if (d.kind === 'range') return x >= Math.min(x1, x2) - NEAR && x <= Math.max(x1, x2) + NEAR && y >= Math.min(y1, y2) - NEAR && y <= Math.max(y1, y2) + NEAR;
      return d.kind !== 'fib' ? distance(x, y, x1, y1, x2, y2) <= NEAR
        : FIB_LEVELS.some(l => { const at = this.y(d.p1 + l * (d.p2 - d.p1)); return distance(x, y, x1, at, x2, at) <= NEAR; });
    });
    return item ? { item, part: 0 } : null;
  }
  priceAxisViews() {
    const tags = [...this.items, ...(this.draft ? [this.draft] : [])].flatMap(d => d.kind === 'level' ? [[d, 'price']] : d.kind === 'measure' || d.kind === 'range' ? [[d, 'p1'], [d, 'p2']] : []);
    return tags.map(([d, key]) => ({ coordinate: () => this.y(d[key]), text: () => this.format(d[key]), textColor: () => '#ffffff', backColor: () => d === this.selected ? SELECTED_COLOR : DRAWING_COLOR }));
  }
  paneViews() {
    return [{ zOrder: () => 'top', renderer: () => ({ draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      for (const d of [...this.items, ...(this.draft ? [this.draft] : [])]) { context.save(); this.paint(context, d, mediaSize.width); context.restore(); }
    }) }) }];
  }
  paint(context, d, width) {
    const on = d === this.selected, line = (x1, y1, x2, y2) => { context.beginPath(); context.moveTo(x1, y1); context.lineTo(x2, y2); context.stroke(); };
    context.strokeStyle = context.fillStyle = on ? SELECTED_COLOR : d.kind === 'fib' ? FIB_COLOR : DRAWING_COLOR;
    context.lineWidth = d.kind === 'fib' ? 1 : 2;
    if (d.kind === 'level') { const y = this.y(d.price); return line(0, y, width, y); }
    if (d.kind === 'text') {
      context.font = TEXT_FONT;
      context.textBaseline = 'middle';
      d.width = context.measureText(d.text).width;  // for hit()
      const x = this.x(d.t1), y = this.y(d.p1);
      context.fillStyle = d.color ?? DRAWING_COLOR;  // its own colour even when selected, so a new one shows
      if (on) context.strokeRect(x - 4, y - 10, d.width + 8, 20);
      return context.fillText(d.text, x, y);
    }
    const [x1, y1, x2, y2] = this.ends(d);
    if (d.kind === 'fib') {
      context.font = '11px system-ui';
      context.textBaseline = 'middle';
      const right = Math.max(x1, x2);
      for (const l of FIB_LEVELS) {
        const price = d.p1 + l * (d.p2 - d.p1), y = this.y(price), text = `${(l * 100).toFixed(1)}%  ${this.format(price)}`, room = context.measureText(text).width;
        line(x1, y, x2, y);
        const left = Math.min(right + 5, width - room - 4), color = context.fillStyle;
        context.fillStyle = 'rgba(255,255,255,.8)';  // readable over candles
        context.fillRect(left - 2, y - 7, room + 4, 14);
        context.fillStyle = color;
        context.fillText(text, left, y);
      }
      context.setLineDash([3, 3]);
    }
    if (d.kind === 'range') this.paintRange(context, d, width, x1, y1, x2, y2);
    else line(x1, y1, x2, y2);
    if (d.kind === 'measure') {
      context.save();  // the start and end prices, out to the price axis
      context.lineWidth = 1;
      context.setLineDash([4, 3]);
      for (const y of [y1, y2]) line(Math.min(x1, x2), y, width, y);
      context.restore();
      context.font = '12px system-ui';
      context.textBaseline = 'middle';
      const text = measureText(d, this.dates, this.week, this.format), room = context.measureText(text).width;
      const left = Math.max(4, Math.min(x2 + 8, width - room - 4)), at = y2 + (d.p2 < d.p1 ? 14 : -14), color = context.fillStyle;
      context.fillStyle = 'rgba(255,255,255,.9)';
      context.fillRect(left - 3, at - 9, room + 6, 18);
      context.fillStyle = color;
      context.fillText(text, left, at);
      for (const [x, y] of [[x1, y1], [x2, y2]]) { context.beginPath(); context.arc(x, y, 3, 0, 2 * Math.PI); context.fill(); }
    }
    if (on) for (const [x, y] of [[x1, y1], [x2, y2]]) { context.beginPath(); context.arc(x, y, 4, 0, 2 * Math.PI); context.fill(); }
  }
  // A shaded box with an arrow along each side's middle: across for the dates, up or down for the price.
  paintRange(context, d, width, x1, y1, x2, y2) {
    const color = context.fillStyle, midX = (x1 + x2) / 2, midY = (y1 + y2) / 2;
    context.globalAlpha = .12;
    context.fillRect(x1, y1, x2 - x1, y2 - y1);
    context.globalAlpha = 1;
    context.lineWidth = 1;
    const arrow = (ax, ay, bx, by) => {
      const a = Math.atan2(by - ay, bx - ax);
      context.beginPath(); context.moveTo(ax, ay); context.lineTo(bx, by);
      for (const side of [-0.5, 0.5]) { context.moveTo(bx, by); context.lineTo(bx - 8 * Math.cos(a + side), by - 8 * Math.sin(a + side)); }
      context.stroke();
    };
    arrow(x1, midY, x2, midY);
    arrow(midX, y1, midX, y2);
    context.font = '12px system-ui';
    context.textBaseline = 'middle';
    context.textAlign = 'center';
    const lines = rangeText(d, this.dates, this.week, this.format), room = Math.max(...lines.map(t => context.measureText(t).width)) + 12;
    const left = Math.max(4, Math.min(midX - room / 2, width - room - 4)), height = 15 * lines.length + 4, top = d.p2 < d.p1 ? y2 + 6 : y2 - height - 6;
    context.fillRect(left, top, room, height);
    context.fillStyle = '#ffffff';
    lines.forEach((text, i) => context.fillText(text, left + room / 2, top + 10 + 15 * i));
    context.fillStyle = color;
  }
}

if (typeof module !== 'undefined') module.exports = { isDrawing, candleOf, dateOf, distance, measureText, rangeText };
