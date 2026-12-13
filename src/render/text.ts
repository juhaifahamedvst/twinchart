// Pure text layout for the painter (no canvas, no DOM): the caller passes its own `measure`.

/**
 * Break `text` into lines of at most `maxW`. It breaks at double spaces when the text has them (so "O 90123.40" stays
 * together), else at single spaces. Text that fits comes back as one line, unchanged; a single word is never cut.
 */
export function wrapText(text: string, maxW: number, measure: (s: string) => number): string[] {
  if (measure(text) <= maxW) return [text];
  const sep = text.includes('  ') ? '  ' : ' ';
  const lines: string[] = [];
  let line = '';
  for (const part of text.split(sep)) {
    const next = line === '' ? part : line + sep + part;
    if (line !== '' && measure(next) > maxW) {
      lines.push(line);
      line = part;
    } else {
      line = next;
    }
  }
  lines.push(line);
  return lines;
}

// ---- the text boxes ("pills") at the top of the chart ----

const PILL_TOP = 4;
const PILL_H = 20;
const PILL_GAP = 4;
/** Between the lines of one wrapped box: tighter than separate boxes, so less of the candles is covered (D79). */
export const PILL_LINE = 16;

export interface PillSize {
  w: number;
  h: number;
}

export function pillHeight(lines: number): number {
  return PILL_H + (lines - 1) * PILL_LINE;
}

/**
 * The y of each box: `left` ones stack at x = 4, `right` ones stack at the right edge of the plot and move down rather
 * than cover a left one.
 */
export function layoutPills(left: readonly PillSize[], right: readonly PillSize[], plotW: number): { left: number[]; right: number[] } {
  let y = PILL_TOP;
  const ly = left.map((b) => {
    const at = y;
    y += b.h + PILL_GAP;
    return at;
  });
  y = PILL_TOP;
  const ry = right.map((b) => {
    left.forEach((l, i) => {
      const beside = 4 + l.w + 8 <= plotW - 4 - b.w;
      if (!beside && y < ly[i]! + l.h && ly[i]! < y + b.h) y = ly[i]! + l.h + PILL_GAP;
    });
    const at = y;
    y += b.h + PILL_GAP;
    return at;
  });
  return { left: ly, right: ry };
}
