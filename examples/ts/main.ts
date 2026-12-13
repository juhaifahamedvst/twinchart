// TypeScript usage. Types come from the built declarations (dist/index.d.ts, dist/feed/index.d.ts).
// Checked by `npm run build && npm run typecheck:examples`. In your app: `import … from 'twinchart'`.
import { createChart, type BarInput, type Chart, type TickResult, type Timeframe } from 'twinchart';
import { createFeed, type FeedEvent } from 'twinchart/feed';

/** Your own data: history first, then live ticks with a seq. */
export function mountOwnData(el: HTMLElement, bars: BarInput[]): Chart {
  const chart = createChart(el, { timeframe: 60, htfGhost: 3600, timeZone: 'UTC' });
  chart.setHistory(bars);

  const last = bars[bars.length - 1];
  if (last) {
    const r: TickResult = chart.pushTick({ time: last.time + 30, price: last.close, seq: 1 });
    if (r === 'late-dropped') console.warn('older than the late window: counted, not painted');
  }

  chart.on('timeframe', (tf: Timeframe, ms: number) => console.log(`switched to ${tf / 60}m in ${ms.toFixed(1)} ms`));
  chart.setTimeframe(300);

  // @ts-expect-error a timeframe is 60 | 300 | 900 | 3600 (proves the declarations are real, not `any`)
  chart.setTimeframe(120);

  return chart;
}

/** Live data from a TwinChart server; returns the cleanup function. */
export function mountLive(el: HTMLElement, server: string): () => void {
  const chart = createChart(el);
  const feed = createFeed(chart, {
    server,
    symbol: 'BTC/USD',
    onEvent: (e: FeedEvent) => {
      if (e.type === 'history') console.log(`history: ${e.bars} bars in ${Math.round(e.ms)} ms`);
    },
  });
  return () => {
    feed.destroy();
    chart.destroy();
  };
}
