import { test } from 'node:test';
import assert from 'node:assert/strict';

import { wrapText } from '../src/render/text.ts';

const CH = 7; // a monospace font: every character is as wide as the next
const measure = (s: string): number => s.length * CH;
const LEGEND = '13 Dec 14:00  O 90123.40  H 90150.00  L 90100.00  C 90120.00  V n/a  · history';
const BADGE = 'connected · no trades for 15 min (market may be closed)';

test('wrapText: text that fits stays one line, unchanged (wide screens look the same)', () => {
  assert.deepEqual(wrapText(LEGEND, 2000, measure), [LEGEND]);
  assert.deepEqual(wrapText(LEGEND, measure(LEGEND), measure), [LEGEND]);
  assert.deepEqual(wrapText('live', 10, measure), ['live'], 'one word is never cut');
  assert.deepEqual(wrapText('', 100, measure), ['']);
});

test('wrapText: on a phone every line of the legend fits and no value is lost or split (D72)', () => {
  for (const maxW of [298, 250, 200]) {
    const lines = wrapText(LEGEND, maxW, measure);
    assert.ok(lines.length > 1);
    for (const l of lines) assert.ok(measure(l) <= maxW, `"${l}" is ${measure(l)} px > ${maxW}`);
    assert.equal(lines.join('  '), LEGEND, 'nothing lost, same order');
    for (const part of ['O 90123.40', 'H 90150.00', 'L 90100.00', 'C 90120.00', 'V n/a', '· history']) {
      assert.ok(lines.some((l) => l.includes(part)), `${part} stays on one line`);
    }
  }
});

test('wrapText: the badge has no double spaces, so it breaks between words', () => {
  const lines = wrapText(BADGE, 280, measure);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(measure(l) <= 280);
  assert.equal(lines.join(' '), BADGE);
});
