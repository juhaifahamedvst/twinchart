// Canvas 2D painter: draws a RenderModel. No business logic: every position and label is already
// computed in core/frame.ts. Two canvases (D1): main (data) and overlay (crosshair + legend).

import type { RenderModel } from '../core/frame.ts';
import type { Theme } from '../core/types.ts';
import { wrapText } from './text.ts';

/** Center a 1-device-pixel line on the pixel grid. */
function crisp(v: number, dpr: number): number {
  return (Math.round(v * dpr) + 0.5) / dpr;
}

function snap(v: number, dpr: number): number {
  return Math.round(v * dpr) / dpr;
}

export function drawMain(ctx: CanvasRenderingContext2D, m: RenderModel, t: Theme, dpr: number): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = t.background;
  ctx.fillRect(0, 0, m.width, m.height);
  ctx.font = t.font;
  const px = 1 / dpr;

  if (m.empty) {
    ctx.fillStyle = t.axisText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(m.empty, m.width / 2, m.height / 2);
    return;
  }
  if (m.plotW <= 0 || m.plotH <= 0) return;

  // Grid.
  ctx.strokeStyle = t.grid;
  ctx.lineWidth = px;
  ctx.beginPath();
  for (const g of m.grid) {
    const y = crisp(g.y, dpr);
    ctx.moveTo(0, y);
    ctx.lineTo(m.plotW, y);
  }
  for (const l of m.timeLabels) {
    const x = crisp(l.x, dpr);
    ctx.moveTo(x, 0);
    ctx.lineTo(x, m.plotH);
  }
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, m.plotW, m.plotH);
  ctx.clip();
  const wick = Math.max(1, Math.round(dpr)) / dpr;

  // F2 ghost: the higher-timeframe candle, faint, behind everything; the forming one has a dashed outline (D63).
  for (const g of m.ghost) {
    const col = g.up ? t.up : t.down;
    const x1 = snap(g.x1, dpr);
    const x2 = snap(g.x2, dpr);
    const top = snap(Math.min(g.oY, g.cY), dpr);
    const bot = snap(Math.max(g.oY, g.cY), dpr);
    const hY = snap(g.hY, dpr);
    const lY = snap(g.lY, dpr);
    const cx = snap((g.x1 + g.x2) / 2, dpr);
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.1;
    ctx.fillRect(x1, top, Math.max(px, x2 - x1), Math.max(px, bot - top));
    ctx.globalAlpha = 0.3;
    ctx.fillRect(cx - wick / 2, hY, wick, Math.max(0, top - hY));
    ctx.fillRect(cx - wick / 2, bot, wick, Math.max(0, lY - bot));
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.45;
    ctx.setLineDash(g.forming ? [4, 3] : []);
    ctx.strokeRect(crisp(g.x1, dpr), crisp(Math.min(g.oY, g.cY), dpr), x2 - x1, Math.max(px, bot - top));
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);

  // Gaps: a hatched band between two bars (F1).
  ctx.fillStyle = t.gap;
  for (const g of m.gaps) {
    for (let y = 0; y < m.plotH; y += 8) ctx.fillRect(snap(g.x - 3, dpr), y, 6, 4);
  }

  // Candles, batched by color.
  for (const up of [true, false]) {
    ctx.fillStyle = up ? t.up : t.down;
    for (const c of m.candles) {
      if (c.up !== up) continue;
      const x = snap(c.x, dpr);
      ctx.fillRect(x - wick / 2, snap(c.wTop, dpr), wick, Math.max(px, snap(c.wBottom, dpr) - snap(c.wTop, dpr)));
      if (c.w > 1) {
        const top = snap(Math.min(c.oY, c.cY), dpr);
        const h = Math.max(px, snap(Math.max(c.oY, c.cY), dpr) - top);
        const w = Math.max(px, snap(c.w, dpr));
        ctx.fillRect(snap(x - w / 2, dpr), top, w, h);
      }
    }
  }

  // F1: the forming candle gets a dashed box (it can still change); a late-fixed candle gets a small dot (D62).
  for (const c of m.candles) {
    if (c.provenance === 'open') {
      const half = Math.max(c.w, 3) / 2 + 2;
      ctx.strokeStyle = t.text;
      ctx.globalAlpha = 0.7;
      ctx.setLineDash([2, 2]);
      ctx.strokeRect(crisp(c.x - half, dpr), crisp(c.wTop - 2, dpr), snap(2 * half, dpr), snap(c.wBottom - c.wTop + 4, dpr));
    } else if (c.provenance === 'late-fixed') {
      ctx.fillStyle = t.warn;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(c.x, c.wBottom + 6, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);

  // Last price line.
  if (m.lastPrice) {
    ctx.strokeStyle = m.lastPrice.up ? t.up : t.down;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    const y = crisp(m.lastPrice.y, dpr);
    ctx.moveTo(0, y);
    ctx.lineTo(m.plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();

  // Axes.
  ctx.strokeStyle = t.grid;
  ctx.beginPath();
  ctx.moveTo(crisp(m.plotW, dpr), 0);
  ctx.lineTo(crisp(m.plotW, dpr), m.plotH);
  ctx.moveTo(0, crisp(m.plotH, dpr));
  ctx.lineTo(m.width, crisp(m.plotH, dpr));
  ctx.stroke();

  ctx.fillStyle = t.axisText;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const g of m.grid) if (g.y > 6 && g.y < m.plotH - 6) ctx.fillText(g.label, m.plotW + 6, g.y);
  ctx.textAlign = 'center';
  for (const l of m.timeLabels) if (l.x > 20 && l.x < m.plotW - 20) ctx.fillText(l.label, l.x, m.plotH + 12);

  if (m.lastPrice && m.lastPrice.y >= 0 && m.lastPrice.y <= m.plotH) {
    label(ctx, m.lastPrice.label, m.plotW, m.lastPrice.y, m.width - m.plotW, m.lastPrice.up ? t.up : t.down, '#fff');
  }
}

function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  bg: string,
  fg: string,
): void {
  ctx.fillStyle = bg;
  ctx.fillRect(x, y - 9, w, 18);
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 6, y);
}

export function drawOverlay(ctx: CanvasRenderingContext2D, m: RenderModel, t: Theme, dpr: number): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, m.width, m.height);
  ctx.font = t.font;

  const c = m.crosshair;
  if (c) {
    ctx.strokeStyle = t.crosshair;
    ctx.lineWidth = 1 / dpr;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(crisp(c.x, dpr), 0);
    ctx.lineTo(crisp(c.x, dpr), m.plotH);
    ctx.moveTo(0, crisp(c.y, dpr));
    ctx.lineTo(m.plotW, crisp(c.y, dpr));
    ctx.stroke();
    ctx.setLineDash([]);
    label(ctx, c.priceLabel, m.plotW, c.y, m.width - m.plotW, '#2a3139', t.text);
    const tw = ctx.measureText(c.timeLabel).width + 12;
    const tx = Math.min(Math.max(0, c.x - tw / 2), m.plotW - tw);
    ctx.fillStyle = '#2a3139';
    ctx.fillRect(tx, m.plotH, tw, 20);
    ctx.fillStyle = t.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(c.timeLabel, tx + 6, m.plotH + 10);
  }

  // Top-left: the OHLC legend (never under a finger, D22), then the F2 ghost legend. On a narrow chart (a phone) a text
  // wraps to more rows, so no value is cut off (D72).
  const wrap = (text: string, dot: string | null): string[] =>
    wrapText(text, m.plotW - 8 - pillWidth(ctx, '', dot), (s) => ctx.measureText(s).width);
  const leftEnds: number[] = [];
  for (const l of [m.legend, m.ghostLegend]) {
    if (!l) continue;
    for (const line of wrap(l.text, null)) {
      const y = PILL_TOP + leftEnds.length * PILL_STEP;
      leftEnds.push(4 + pill(ctx, line, 4, y, l.up ? t.up : t.down, null));
    }
  }

  // Top-right: the F1 badge, then the counters. A pill moves down a row rather than cover a legend.
  const right: { text: string; color: string; dot: string | null }[] = [];
  if (m.badge) {
    const c = m.badge.tone === 'ok' ? t.up : m.badge.tone === 'warn' ? t.warn : t.down;
    right.push({ text: m.badge.text, color: c, dot: c });
  }
  if (m.counters) right.push({ text: m.counters, color: t.warn, dot: null });
  let row = 0;
  for (const r of right) {
    let dot = r.dot; // on the first line only
    for (const line of wrap(r.text, dot)) {
      const w = pillWidth(ctx, line, dot);
      while (row < leftEnds.length && m.plotW - 4 - w < leftEnds[row]! + 8) row++;
      pill(ctx, line, m.plotW - 4 - w, PILL_TOP + row * PILL_STEP, r.color, dot);
      row++;
      dot = null;
    }
  }
}

const PILL_TOP = 4;
const PILL_STEP = 24;
const PILL_BG = 'rgba(15,19,24,0.8)';

function pillWidth(ctx: CanvasRenderingContext2D, text: string, dot: string | null): number {
  return ctx.measureText(text).width + 12 + (dot ? 12 : 0);
}

/** A text box with an optional status dot; returns its width. */
function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fg: string, dot: string | null): number {
  const w = pillWidth(ctx, text, dot);
  ctx.fillStyle = PILL_BG;
  ctx.fillRect(x, y, w, 20);
  let tx = x + 6;
  if (dot) {
    ctx.fillStyle = dot;
    ctx.beginPath();
    ctx.arc(x + 10, y + 10, 4, 0, Math.PI * 2);
    ctx.fill();
    tx += 12;
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, tx, y + 10);
  return w;
}
