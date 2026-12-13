// TwinChart public entry: createChart + types. Nothing else is public (contracts §1).
export { createChart } from './chart.ts';
export type { Chart, DebugStats } from './chart.ts';
export type {
  BarInput,
  BarView,
  ChartEvents,
  ChartOptions,
  ChartSnapshot,
  Counters,
  FeedStatus,
  Provenance,
  Theme,
  TickInput,
  TickResult,
  Timeframe,
} from './core/types.ts';

export const version = '0.1.0';
