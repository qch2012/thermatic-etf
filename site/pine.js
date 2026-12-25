// The user's own TradingView (Pine) scripts on the Charts tab (SPEC 6.9): running one in pine-worker.js and drawing its result with
// Lightweight Charts. Used by charts.js, which loads after it.
const SCRIPT_SECONDS = 10;  // then the script is stopped
const PINE_BLUE = '#2962FF', CLEAR = 'rgba(0,0,0,0)';  // Pine's default plot colour; "no colour"

const scriptName = code => code.match(/^\s*(?:indicator|strategy|study)\s*\(\s*(?:title\s*=\s*)?(["'])(.+?)\1/m)?.[2] ?? 'Untitled script';

// Why a script can't run here, when the version line says so. Resin reads v5 and v6 only.
function versionProblem(code) {
  const version = Number(code.match(/^\s*\/\/\s*@version\s*=\s*(\d+)/m)?.[1] ?? 1);
  return version < 5 ? `This is Pine v${version}. Only v5 and v6 run here; TradingView's editor can convert it.` : null;
}

// Titles of plots the script hides. Resin doesn't report display.none.
// ponytail: reads single-line plot() calls with a quoted title; a hidden plot written another way is drawn.
const hiddenPlots = code => new Set(code.split('\n').filter(l => /\bplot\s*\(/.test(l) && /display\s*=\s*display\.none/.test(l)).map(l => l.match(/,\s*(?:title\s*=\s*)?(["'])(.*?)\1/)?.[2]));

// The drawings still on the chart at the end: not deleted, and like TradingView only the last 50 of each kind unless the script asks for more.
function keptDrawings(drawings, code) {
  const limit = { line: 'lines', label: 'labels', box: 'boxes' };
  return Object.entries(limit).flatMap(([kind, plural]) => {
    const most = Math.min(500, Number(code.match(new RegExp(`max_${plural}_count\\s*=\\s*(\\d+)`))?.[1] ?? 50));
    return most ? drawings.filter(d => d.kind === kind && !d.state.deleted).slice(-most) : [];
  });
}

// One plot as chart points. Gaps: "linebr" and "areabr" stop at them, the other lines run across, as in Pine.
function plotPoints(plot, times) {
  const points = [], breaks = plot.style.endsWith('br');
  plot.values.forEach((value, i) => {
    const time = times[i + plot.offset];
    if (time === undefined || value == null || Number.isNaN(value)) return;
    const gap = breaks && points.length && points.at(-1).i !== i - 1;
    if (gap) points.at(-1).color = CLEAR;  // a point's colour is that of the line leaving it
    points.push({ i, time, value, ...(plot.colors ? { color: plot.colors[i] ?? CLEAR } : {}) });
  });
  return points.map(({ i, ...point }) => point);
}

function runScript(code, candles, week) {
  const problem = versionProblem(code);
  if (problem) return Promise.resolve({ error: problem });
  return new Promise(resolve => {
    const worker = new Worker('pine-worker.js?v=2026-12-24c');
    const finish = result => { clearTimeout(timer); worker.terminate(); resolve(result); };
    const timer = setTimeout(() => finish({ error: `Stopped after ${SCRIPT_SECONDS} seconds.` }), SCRIPT_SECONDS * 1000);
    worker.onmessage = event => finish(event.data);
    worker.onerror = event => { event.preventDefault(); finish({ error: event.message || 'The script engine failed to load.' }); };
    worker.postMessage({ code, candles, week });
  });
}

// What Lightweight Charts has no series for: background colours, fills, lines, boxes and labels. `shapes` get (context, x, y, size, candle width).
class PineCanvas {
  constructor(under, over) { this.under = under; this.over = over; }
  attached({ chart, series }) { this.chart = chart; this.series = series; }
  paneViews() {
    const view = (shapes, zOrder) => ({ zOrder: () => zOrder, renderer: () => ({ draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const scale = this.chart.timeScale();
      const width = scale.options().barSpacing, x = i => scale.logicalToCoordinate(i), y = price => this.series.priceToCoordinate(price);
      for (const shape of shapes) { context.save(); shape(context, x, y, mediaSize, width); context.restore(); }
    }) }) });
    return [view(this.under, 'bottom'), view(this.over, 'top')];
  }
}

// Shapes drawn as a symbol, like TradingView's; the others become arrows, circles and squares.
const GLYPHS = { triangleup: '▲', triangledown: '▼', xcross: '✕', cross: '+', diamond: '◆', flag: '⚑' };

// Draws a script's or built-in indicator's `viz` on the chart: overlay scripts on the prices, others in a new panel. Returns what could not be drawn.
function drawScript(L, chart, main, candles, viz, code) {
  const times = candles.map(c => c[0]), hidden = hiddenPlots(code), pane = viz.overlay ? 0 : chart.panes().length;
  const paneOf = item => item.forceOverlay ? 0 : pane;
  const colorAt = (item, i) => item.colors ? item.colors[i] : item.color;
  const plots = viz.plots.map(p => ({ ...p, hidden: hidden.has(p.title) }));
  let anchor = pane ? null : main;  // the series that the panel's markers, levels and shapes hang on
  for (const plot of plots) {
    if (plot.hidden) continue;
    const bars = plot.style === 'histogram' || plot.style === 'columns', dots = plot.style === 'circles' || plot.style === 'cross';
    const color = plot.color ?? PINE_BLUE, where = paneOf(plot), shared = { title: '', priceLineVisible: plot.trackprice, lastValueVisible: where > 0 && plot.title !== '',
      ...(plot.format ? { priceFormat: { type: plot.format } } : {}), ...(plot.strip ? { priceScaleId: 'strip', priceFormat: { type: 'volume' } } : {}) };  // strip: along the bottom of the prices
    const series = bars ? chart.addSeries(L.HistogramSeries, { ...shared, color, base: plot.histbase }, where)
      : chart.addSeries(L.LineSeries, { ...shared, color, lineWidth: Math.min(4, Math.max(1, plot.linewidth)), crosshairMarkerVisible: false, lineVisible: !dots, pointMarkersVisible: dots,
        lineType: plot.style.startsWith('stepline') ? L.LineType.WithSteps : L.LineType.Simple }, where);
    series.setData(plotPoints(plot, times));
    if (plot.strip) {
      series.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      main.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.22 } });
    }
    if (where === pane) anchor ??= series;
  }
  if (!anchor && (viz.hlines.length || viz.shapes.length || viz.chars.length || viz.arrows.length || viz.fills.length || viz.bgcolors.length || viz.drawings.length)) {
    anchor = chart.addSeries(L.LineSeries, { visible: false }, pane);
    anchor.setData(candles.map(c => ({ time: c[0], value: c[4] })));
  }
  for (const h of viz.hlines) {
    if (h.price != null) anchor.createPriceLine({ price: h.price, color: h.color ?? '#787B86', lineWidth: Math.min(4, h.linewidth), lineStyle: { dashed: L.LineStyle.Dashed, dotted: L.LineStyle.Dotted }[h.linestyle] ?? L.LineStyle.Solid, axisLabelVisible: false });
  }

  const markers = new Map();  // series -> markers
  const mark = (item, i, below, shape, color, text) => {
    const time = times[i + item.offset], on = item.forceOverlay ? main : anchor;
    if (time !== undefined) markers.set(on, [...(markers.get(on) ?? []), { time, position: below ? 'belowBar' : 'aboveBar', shape, color: color ?? PINE_BLUE, text: text ?? '', ...(GLYPHS[item.style] ? { size: 0, text: [GLYPHS[item.style], text].filter(Boolean).join(' ') } : {}) }]);
  };
  const isBelow = item => item.location === 'belowbar' || item.location === 'bottom';
  for (const s of viz.shapes) {
    const shape = /up$/.test(s.style) ? 'arrowUp' : /down$/.test(s.style) ? 'arrowDown' : /square|diamond|flag/.test(s.style) ? 'square' : 'circle';
    s.condition.forEach((on, i) => { if (on) mark(s, i, isBelow(s), shape, colorAt(s, i), s.text); });
  }
  for (const c of viz.chars) c.condition.forEach((on, i) => { if (on) mark(c, i, isBelow(c), 'circle', colorAt(c, i), [c.char, c.text].filter(Boolean).join(' ')); });
  for (const a of viz.arrows) a.values.forEach((v, i) => { if (v) mark(a, i, v > 0, v > 0 ? 'arrowUp' : 'arrowDown', v > 0 ? a.colorup ?? '#4CAF50' : a.colordown ?? '#FF5252'); });
  for (const [series, list] of markers) L.createSeriesMarkers(series, list.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)));

  const bars = viz.barcolors.filter(b => b.color || b.colors);
  if (bars.length) {
    main.setData(main.data().map((point, i) => {
      const color = bars.map(b => colorAt(b, i - b.offset)).findLast(Boolean);
      return color ? { ...point, color, ...('open' in point ? { wickColor: color } : {}) } : point;
    }));
  }

  const under = new Map([[main, []], [anchor, []]]), over = new Map([[main, []], [anchor, []]]);
  const put = (layer, item, shape) => layer.get(item.forceOverlay ? main : anchor)?.push(shape);
  for (const b of viz.bgcolors) {
    put(under, b, (context, x, y, size, width) => candles.forEach((_, i) => {
      const color = colorAt(b, i), left = x(i + b.offset) - width / 2, right = left + width;
      if (!color || right < 0 || left > size.width) return;
      context.fillStyle = color;
      context.fillRect(left, 0, right - left + 0.5, size.height);
    }));
  }
  for (const f of viz.fills) {
    const edge = end => end?.kind === 'plot' ? i => viz.plots[end.index].values[i] : end ? () => viz.hlines[end.index].price : null;
    const a = edge(f.a), b = edge(f.b), offset = f.a?.kind === 'plot' ? viz.plots[f.a.index].offset : 0;
    if (!a || !b) continue;
    const forceOverlay = [f.a, f.b].some(end => end.kind === 'plot' && viz.plots[end.index].forceOverlay);
    put(under, { forceOverlay }, (context, x, y, size) => {
      for (let i = 1; i < candles.length; i++) {
        const left = x(i - 1 + offset), right = x(i + offset), color = colorAt(f, i), corners = [a(i - 1), a(i), b(i), b(i - 1)];
        if (!color || right < 0 || left > size.width || corners.some(v => v == null || Number.isNaN(v))) continue;
        const [a0, a1, b1, b0] = corners.map(y);
        context.fillStyle = color;
        context.beginPath();
        context.moveTo(left, a0); context.lineTo(right, a1); context.lineTo(right, b1); context.lineTo(left, b0);
        context.fill();
      }
    });
  }
  // Drawings place themselves by candle number, or by time in ms (xloc.bar_time).
  const at = v => v > 1e9 ? times.findLastIndex(t => Date.parse(t) <= v) : v;
  const dash = style => /dash/.test(style ?? '') ? [6, 4] : /dot/.test(style ?? '') ? [2, 3] : [];
  for (const { kind, bar, state: s } of keptDrawings(viz.drawings, code)) {
    put(over, {}, (context, x, y, size) => {
      if (kind === 'line') {
        let [x1, y1, x2, y2] = [x(at(s.x1)), y(s.y1), x(at(s.x2)), y(s.y2)];
        if ([x1, y1, x2, y2].some(v => v == null || Number.isNaN(v))) return;
        const slope = x2 === x1 ? 0 : (y2 - y1) / (x2 - x1), extend = s.extend ?? '';
        if (/right|both/.test(extend) && x2 > x1) { y2 += slope * (size.width - x2); x2 = size.width; }
        if (/left|both/.test(extend) && x2 > x1) { y1 -= slope * x1; x1 = 0; }
        context.strokeStyle = s.color ?? PINE_BLUE;
        context.lineWidth = s.width || 1;
        context.setLineDash(dash(s.style));
        context.beginPath(); context.moveTo(x1, y1); context.lineTo(x2, y2); context.stroke();
      } else if (kind === 'box') {
        const left = x(at(s.left)), right = /right|both/.test(s.extend ?? '') ? size.width : x(at(s.right)), top = y(s.top), bottom = y(s.bottom);
        if ([left, right, top, bottom].some(v => v == null || Number.isNaN(v))) return;
        context.fillStyle = s.bgcolor === undefined ? PINE_BLUE : s.bgcolor ?? CLEAR;
        context.fillRect(left, top, right - left, bottom - top);
        context.strokeStyle = s.border_color === undefined ? PINE_BLUE : s.border_color ?? CLEAR;
        context.lineWidth = s.border_width ?? 1;
        context.setLineDash(dash(s.border_style));
        if (context.lineWidth && s.border_width !== 0) context.strokeRect(left, top, right - left, bottom - top);
        if (s.text) { context.fillStyle = s.text_color ?? '#131722'; context.font = '11px system-ui'; context.textAlign = 'center'; context.fillText(s.text, (left + right) / 2, (top + bottom) / 2 + 4); }
      } else {
        const i = Math.min(candles.length - 1, Math.max(0, at(s.x) || bar)), below = /belowbar/.test(s.yloc ?? ''), above = /abovebar/.test(s.yloc ?? '');
        const lines = (s.text ?? '').split('\n'), cx = x(at(s.x)), cy = y(below ? candles[i][3] : above ? candles[i][2] : s.y);
        if (cx == null || cy == null || Number.isNaN(cx) || Number.isNaN(cy)) return;
        context.font = '11px system-ui';
        context.textAlign = 'center';
        const width = Math.max(...lines.map(l => context.measureText(l).width)) + 8, height = lines.length * 13 + 4;
        const style = s.style ?? '', up = below || /label_up|lower/.test(style), middle = /center|left|right/.test(style), top = middle ? cy - height / 2 : up ? cy + 5 : cy - height - 5;
        const left = /label_left/.test(style) ? cx + 5 : /label_right/.test(style) ? cx - width - 5 : cx - width / 2, bare = /none/.test(style);
        context.fillStyle = bare ? CLEAR : s.color === undefined ? PINE_BLUE : s.color ?? CLEAR;
        context.fillRect(left, top, width, height);
        context.fillStyle = s.textcolor ?? (bare ? '#131722' : '#ffffff');
        lines.forEach((l, n) => context.fillText(l, left + width / 2, top + 13 * (n + 1)));
      }
    });
  }
  for (const series of new Set([main, anchor])) {
    if (series && (under.get(series).length || over.get(series).length)) series.attachPrimitive(new PineCanvas(under.get(series), over.get(series)));
  }
  return [viz.drawings.some(d => d.kind === 'table') && 'tables', (viz.candles.length || viz.plotbars.length) && 'its own candles'].filter(Boolean);
}

if (typeof module !== 'undefined') module.exports = { scriptName, versionProblem, hiddenPlots, keptDrawings, plotPoints };
