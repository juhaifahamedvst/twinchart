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
