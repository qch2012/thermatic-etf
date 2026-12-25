// The user's own lines on the Charts tab (SPEC 6.9): horizontal lines, trend lines and Fibonacci retracements. Used by charts.js.
// A drawing is {kind: 'level', price} or {kind: 'trend' | 'fib', t1, p1, t2, p2}, with dates, so it stays put on weekly candles.
const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const DRAWING_COLOR = '#2962ff', SELECTED_COLOR = '#d9480f', FIB_COLOR = '#9a6700';
const NEAR = 6;  // px from a line that still hits it

const isDrawing = d => d?.kind === 'level' ? Number.isFinite(d.price)
  : (d?.kind === 'trend' || d?.kind === 'fib') && [d.t1, d.t2].every(t => !Number.isNaN(Date.parse(t))) && [d.p1, d.p2].every(Number.isFinite);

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
    if (this.selected && this.selected.kind !== 'level') {
      const [x1, y1, x2, y2] = this.ends(this.selected);
      for (const [part, ex, ey] of [[1, x1, y1], [2, x2, y2]]) if (Math.hypot(x - ex, y - ey) <= NEAR + 4) return { item: this.selected, part };
    }
    const item = this.items.findLast(d => {
      if (d.kind === 'level') return Math.abs(this.y(d.price) - y) <= NEAR;
      const [x1, y1, x2, y2] = this.ends(d);
      return d.kind === 'trend' ? distance(x, y, x1, y1, x2, y2) <= NEAR
        : FIB_LEVELS.some(l => { const at = this.y(d.p1 + l * (d.p2 - d.p1)); return distance(x, y, x1, at, x2, at) <= NEAR; });
    });
    return item ? { item, part: 0 } : null;
  }
  priceAxisViews() {
    return this.items.filter(d => d.kind === 'level').map(d => ({ coordinate: () => this.y(d.price), text: () => this.format(d.price), textColor: () => '#ffffff', backColor: () => d === this.selected ? SELECTED_COLOR : DRAWING_COLOR }));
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
    line(x1, y1, x2, y2);
    if (on) for (const [x, y] of [[x1, y1], [x2, y2]]) { context.beginPath(); context.arc(x, y, 4, 0, 2 * Math.PI); context.fill(); }
  }
}

if (typeof module !== 'undefined') module.exports = { isDrawing, candleOf, dateOf, distance };
