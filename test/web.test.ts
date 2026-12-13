// The DOM host's sizing, with a tiny fake DOM whose boxes follow the CSS the host sets. Real layout is checked in Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';

interface Container {
  /** Content box (inside the padding) and the padding on each side. */
  w: number;
  h: number;
  pad: number;
  /** false = `height: auto` (or only a min-height): a percentage height of a child is then 0. */
  definite: boolean;
}

function fakeEl(tag: string, box: Container) {
  const style: Record<string, string> = {};
  Object.defineProperty(style, 'cssText', {
    set(v: string) {
      for (const d of v.split(';')) {
        const i = d.indexOf(':');
        if (i > 0) style[d.slice(0, i).trim()] = d.slice(i + 1).trim();
      }
    },
  });
  const ctx = {};
  return {
    tag,
    style,
    width: 0,
    height: 0,
    children: [] as unknown[],
    get clientWidth(): number {
      return style.width === '100%' ? box.w : parseFloat(style.width ?? '0');
    },
    get clientHeight(): number {
      return style.height === '100%' ? (box.definite ? box.h : 0) : parseFloat(style.height ?? '0');
    },
    setAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    appendChild(c: unknown) {
      this.children.push(c);
    },
    remove() {},
    getContext: () => ctx,
  };
}

async function host(box: Container, coarse = false) {
  const frames: (() => void)[] = [];
  const draws: number[] = [];
  Object.assign(globalThis, {
    window: {
      devicePixelRatio: 2,
      setTimeout: () => 1,
      clearTimeout() {},
      requestAnimationFrame: (fn: () => void) => frames.push(fn),
      cancelAnimationFrame() {},
      matchMedia: (q: string) => ({ matches: coarse && q === '(pointer: coarse)' }),
      getComputedStyle: () => ({ paddingTop: `${box.pad}px`, paddingBottom: `${box.pad}px` }),
    },
  });
  const made: ReturnType<typeof fakeEl>[] = [];
  const container = {
    clientWidth: box.w + 2 * box.pad,
    clientHeight: box.h + 2 * box.pad,
    appendChild() {},
    ownerDocument: {
      createElement(tag: string) {
        const e = fakeEl(tag, box);
        made.push(e);
        return e;
      },
    },
  };
  const sizes: number[][] = [];
  const path: string = '../src/platform/web.ts'; // not a literal: this test project has no DOM types
  const { WebHost } = await import(path);
  const h = new WebHost(container, { resize: (w: number, hh: number) => void sizes.push([w, hh]) }, (d: number) => void draws.push(d));
  const wrap = made[0]!;
  const canvas = made.find((e) => e.tag === 'canvas')!;
  const [fit, live] = made.filter((e) => e.tag === 'button');
  /** Run the pending animation frames. */
  const paint = (): void => frames.splice(0).forEach((fn) => fn());
  const setDpr = (v: number): void => void ((globalThis as unknown as { window: { devicePixelRatio: number } }).window.devicePixelRatio = v);
  return { h, wrap, canvas, sizes, fit: fit!.style, live: live!.style, frames, draws, paint, setDpr };
}

test('the chart fills the content box: padding on the container never cuts the axes off (D77)', async () => {
  const { h, canvas, sizes } = await host({ w: 420, h: 90, pad: 30, definite: true });
  assert.deepEqual(sizes.at(-1), [420, 90]);
  assert.deepEqual([canvas.style.width, canvas.style.height, canvas.width], ['420px', '90px', 840]);
  h.destroy();
});

test('resize(w, h) shows the whole chart at that size in any container; resize() follows it again (D77)', async () => {
  for (const definite of [true, false]) {
    const { h, wrap, sizes } = await host({ w: 480, h: definite ? 100 : 0, pad: 0, definite });
    h.resize(400, 150);
    assert.deepEqual(sizes.at(-1), [400, 150]);
    assert.deepEqual([wrap.clientWidth, wrap.clientHeight], [400, 150], 'the clipping box has the same size');
    h.resize();
    assert.deepEqual([wrap.style.width, sizes.at(-1)], ['100%', [480, definite ? 100 : 0]]);
    h.destroy();
  }
});

test('a container with only a min-height still shows the chart (D77)', async () => {
  const { h, wrap, sizes } = await host({ w: 480, h: 300, pad: 10, definite: false });
  assert.deepEqual(sizes.at(-1), [480, 300]);
  assert.deepEqual([wrap.clientWidth, wrap.clientHeight], [480, 300]);
  h.destroy();
});

const px = (v: string | undefined): number => parseFloat(v ?? 'NaN');

test('touch: Fit and Live are thumb-sized, apart from each other and away from the newest candle (D80)', async () => {
  const { h, fit, live } = await host({ w: 370, h: 300, pad: 0, definite: true }, true);
  h.placeButtons(300, 276, true, true);
  for (const b of [fit, live]) {
    assert.ok(px(b['height']) >= 40 && px(b['min-width']) >= 44, JSON.stringify(b));
    assert.equal(b['right'], undefined, 'the newest candle is at the right edge');
    assert.equal(b['bottom'], '32px', 'just above the time axis');
  }
  assert.equal(fit['left'], '8px');
  assert.ok(px(live['left']) >= px(fit['left']) + px(fit['width']) + 8, 'at least 8 px between them');
  h.destroy();
});

test('a long-press never selects text: Safari gets its own prefixed properties (D83; not tested on iOS)', async () => {
  const { h, wrap } = await host({ w: 370, h: 300, pad: 0, definite: true }, true);
  for (const p of ['user-select', '-webkit-user-select', '-webkit-touch-callout']) assert.equal(wrap.style[p], 'none', p);
  h.destroy();
});

test('mouse: Fit and Live stay small, at the bottom right (D80)', async () => {
  const { h, fit, live } = await host({ w: 1000, h: 300, pad: 0, definite: true });
  h.placeButtons(930, 276, true, true);
  assert.deepEqual([fit['right'], fit['bottom'], fit['left'], fit['height']], ['78px', '32px', undefined, undefined]);
  assert.deepEqual([live['right'], live['bottom']], ['126px', '32px']);
  h.destroy();
});

test('a new pixel ratio (another monitor, browser zoom) re-sizes the canvas of a fixed-size chart (D87)', async () => {
  const { h, canvas, frames, draws, paint, setDpr } = await host({ w: 500, h: 150, pad: 0, definite: true });
  paint();
  assert.deepEqual([canvas.width, canvas.height], [1000, 300]);
  draws.length = 0;
  setDpr(1.25); // the CSS size is the same, so no ResizeObserver callback
  h.requestDraw(2); // the next redraw: a tick, the 1 s clock or the mouse
  paint();
  assert.deepEqual([canvas.width, canvas.height, canvas.style.width], [625, 188, '500px']);
  assert.deepEqual(draws, [3], 'one full draw in the same frame: no blank canvas in between');
  assert.equal(frames.length, 0);
  h.requestDraw(2);
  paint();
  assert.deepEqual(draws, [3, 2], 'an overlay draw stays an overlay draw');
  h.destroy();
});
