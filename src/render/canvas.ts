// Canvas 2D painter: draws a RenderModel. No business logic: every position and label is already
// computed in core/frame.ts. Two canvases (D1): main (data) and overlay (crosshair + legend).

import type { RenderModel } from '../core/frame.ts';
import type { Theme } from '../core/types.ts';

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

  // Gaps: a hatched band between two bars (F1).
  ctx.fillStyle = t.gap;
  for (const g of m.gaps) {
    for (let y = 0; y < m.plotH; y += 8) ctx.fillRect(snap(g.x - 3, dpr), y, 6, 4);
  }

  // Candles, batched by color.
  const wick = Math.max(1, Math.round(dpr)) / dpr;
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

  // The OHLC legend sits in the top-left, never under a finger (D22).
  if (m.legend) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(m.legend.text).width + 12;
    ctx.fillStyle = 'rgba(15,19,24,0.8)';
    ctx.fillRect(4, 4, w, 20);
    ctx.fillStyle = m.legend.up ? t.up : t.down;
    ctx.fillText(m.legend.text, 10, 14);
  }
}
