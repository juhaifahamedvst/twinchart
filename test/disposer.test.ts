import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Disposer } from '../src/platform/disposer.ts';

function fakeFrames(): { sched: ConstructorParameters<typeof Disposer>[0]; flush: () => void } {
  let next = 1;
  const queue = new Map<number, (t: number) => void>();
  return {
    sched: {
      setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
      clearTimeout: (id) => clearTimeout(id as unknown as NodeJS.Timeout),
      requestFrame: (fn) => {
        const id = next++;
        queue.set(id, fn);
        return id;
      },
      cancelFrame: (id) => {
        queue.delete(id);
      },
    },
    flush: () => {
      for (const [id, fn] of [...queue]) {
        queue.delete(id);
        fn(0);
      }
    },
  };
}

test('Disposer: counts go up and down; dispose() brings all to 0, twice', () => {
  const { sched, flush } = fakeFrames();
  const d = new Disposer(sched);
  const target = new EventTarget();
  let hits = 0;
  const off = d.listen(target, 'ping', () => hits++);
  d.listen(target, 'pong', () => hits++, { passive: true });
  d.timeout(() => hits++, 60_000);
  d.frame(() => hits++);
  d.frame(() => hits++);
  d.observe({ disconnect: () => hits++ });
  assert.deepEqual(d.stats(), { listeners: 2, timers: 1, rafs: 2, observers: 1 });

  target.dispatchEvent(new Event('ping'));
  off();
  target.dispatchEvent(new Event('ping'));
  assert.equal(hits, 1, 'the removed listener no longer fires');
  flush();
  assert.equal(d.stats().rafs, 0, 'a fired frame is no longer counted');

  d.dispose();
  assert.deepEqual(d.stats(), { listeners: 0, timers: 0, rafs: 0, observers: 0 });
  target.dispatchEvent(new Event('pong'));
  assert.equal(hits, 4, 'two frames + one disconnect, no listener after dispose');
  d.dispose();
  d.listen(target, 'pong', () => hits++);
  d.frame(() => hits++);
  assert.deepEqual(d.stats(), { listeners: 0, timers: 0, rafs: 0, observers: 0 }, 'no registration after dispose');
});
