// The web platform layer: owns the DOM. Canvases, pointer/wheel input, ResizeObserver and the animation
// frame, all registered in one Disposer. It turns events into calls on the handlers; no chart math here (D23).

import { Disposer } from './disposer.ts';
import { KEY_HELP, keyAction } from './keys.ts';

export const DIRTY_MAIN = 1;
export const DIRTY_OVERLAY = 2;
export const DIRTY_ALL = 3;

export interface HostHandlers {
  resize(w: number, h: number): void;
  pan(dx: number): void;
  zoom(x: number, factor: number): void;
  pinch(cx: number, prevDist: number, dist: number): void;
  hover(x: number, y: number): void;
  leave(): void;
  fit(): void;
  live(): void;
}

const LONG_PRESS_MS = 400; // touch: hold this long without moving → crosshair (D58)
const LONG_PRESS_SLOP = 8; // px a finger may wobble before the press becomes a pan
const CLOCK_MS = 1000;

const BUTTON_CSS =
  'position:absolute;z-index:2;padding:4px 10px;font:12px system-ui,sans-serif;border-radius:4px;cursor:pointer;' +
  'border:1px solid rgba(255,255,255,0.2);background:rgba(30,36,44,0.9);color:#d6dbe1;';

/** Touch screens: thumb-sized (D80). */
const TOUCH_FIT_W = 48;
const TOUCH_BUTTON_CSS = 'height:40px;min-width:44px;font-size:14px;box-sizing:border-box;';

export class WebHost {
  readonly disposer: Disposer;
  #container: HTMLElement;
  #wrap: HTMLDivElement;
  #main: HTMLCanvasElement;
  #over: HTMLCanvasElement;
  #mainCtx: CanvasRenderingContext2D;
  #overCtx: CanvasRenderingContext2D;
  #fitBtn: HTMLButtonElement;
  #liveBtn: HTMLButtonElement;
  #h: HostHandlers;
  #draw: (dirty: number) => void;
  #w = 0;
  #hgt = 0;
  #plotW = 0;
  #dpr = 1;
  #fixed: { w: number; h: number } | null = null;
  #pointers = new Map<number, { x: number; y: number }>();
  #dirty = 0;
  #rafPending = false;
  #press: { id: number; x: number; y: number; off: () => void } | null = null; // a pending touch long-press
  #crossId: number | null = null; // the touch pointer that drives the crosshair after a long-press
  #clock = false;
  #coarse = false; // the main pointer is a finger

  constructor(container: HTMLElement, handlers: HostHandlers, draw: (dirty: number) => void) {
    this.#container = container;
    this.#h = handlers;
    this.#draw = draw;
    this.disposer = new Disposer({
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (id) => window.clearTimeout(id),
      requestFrame: (fn) => window.requestAnimationFrame(fn),
      cancelFrame: (id) => window.cancelAnimationFrame(id),
    });

    this.#coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const doc = container.ownerDocument;
    this.#wrap = doc.createElement('div');
    this.#wrap.style.cssText =
      'position:relative;width:100%;height:100%;overflow:hidden;user-select:none;' +
      '-webkit-user-select:none;-webkit-touch-callout:none;'; // Safari: a long-press is the crosshair (D83)
    this.#wrap.tabIndex = 0; // keyboard: Tab to the chart, or click it (D66)
    this.#wrap.setAttribute('role', 'application');
    this.#wrap.setAttribute('aria-label', KEY_HELP);
    this.#main = doc.createElement('canvas');
    this.#over = doc.createElement('canvas');
    for (const c of [this.#main, this.#over]) {
      c.style.cssText = 'position:absolute;left:0;top:0;display:block;touch-action:none;';
      this.#wrap.appendChild(c);
    }
    this.#mainCtx = this.#main.getContext('2d', { alpha: false })!;
    this.#overCtx = this.#over.getContext('2d')!;

    this.#fitBtn = this.#button('Fit', () => this.#h.fit());
    this.#liveBtn = this.#button('Live ›', () => this.#h.live());
    this.#liveBtn.style.display = 'none';
    container.appendChild(this.#wrap);

    this.#bindInput();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (!this.#fixed) this.#measure();
      });
      ro.observe(container);
      this.disposer.observe(ro);
    }
    this.#measure();
  }

  get mainCtx(): CanvasRenderingContext2D {
    return this.#mainCtx;
  }
  get overlayCtx(): CanvasRenderingContext2D {
    return this.#overCtx;
  }
  get dpr(): number {
    return this.#dpr;
  }
  get width(): number {
    return this.#w;
  }
  get height(): number {
    return this.#hgt;
  }

  /** Coalesce draws into one animation frame. */
  requestDraw(flags: number): void {
    this.#dirty |= flags;
    if (this.#rafPending || this.disposer.disposed) return;
    this.#rafPending = true;
    this.disposer.frame(() => {
      // Another monitor or a browser zoom: the CSS size can stay the same, so no ResizeObserver callback (D87).
      if ((window.devicePixelRatio || 1) !== this.#dpr) this.#measure();
      this.#rafPending = false;
      const d = this.#dirty;
      this.#dirty = 0;
      this.#draw(d);
    });
  }

  /** A 1 s overlay redraw (the F1 badge counts seconds). Idempotent; in the Disposer, so destroy() stops it (D64). */
  startClock(): void {
    if (this.#clock || this.disposer.disposed) return;
    this.#clock = true;
    const tick = (): void => {
      this.requestDraw(DIRTY_OVERLAY);
      this.disposer.timeout(tick, CLOCK_MS);
    };
    this.disposer.timeout(tick, CLOCK_MS);
  }

  /** Explicit size, or re-measure the container. */
  resize(w?: number, h?: number): void {
    if (w !== undefined && h !== undefined && Number.isFinite(w) && Number.isFinite(h)) {
      this.#fixed = { w: Math.max(0, w), h: Math.max(0, h) };
    } else {
      this.#fixed = null;
    }
    this.#measure();
  }

  placeButtons(plotW: number, plotH: number, showLive: boolean, hasData: boolean): void {
    this.#plotW = plotW;
    const right = this.#w - plotW + 8;
    const bottom = this.#hgt - plotH + 8;
    if (this.#coarse) {
      // Big buttons at the bottom left: at the right they would cover the newest candles (D80).
      this.#fitBtn.style.left = '8px';
      this.#fitBtn.style.width = `${TOUCH_FIT_W}px`;
      this.#liveBtn.style.left = `${8 + TOUCH_FIT_W + 8}px`;
    } else {
      this.#fitBtn.style.right = `${right}px`;
      this.#liveBtn.style.right = `${right + 48}px`;
    }
    this.#fitBtn.style.bottom = `${bottom}px`;
    this.#fitBtn.style.display = hasData ? '' : 'none';
    this.#liveBtn.style.bottom = `${bottom}px`;
    this.#liveBtn.style.display = showLive ? '' : 'none';
  }

  destroy(): void {
    this.disposer.dispose();
    this.#press = null;
    this.#crossId = null;
    for (const c of [this.#main, this.#over]) {
      c.width = 0; // free the backing store now, not at GC (CLAUDE.md rule 5)
      c.height = 0;
    }
    this.#pointers.clear();
    this.#wrap.remove();
  }

  // ---- internals ----

  #button(text: string, onClick: () => void): HTMLButtonElement {
    const b = this.#container.ownerDocument.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.style.cssText = BUTTON_CSS + (this.#coarse ? TOUCH_BUTTON_CSS : '');
    this.disposer.listen(b, 'click', onClick);
    this.#wrap.appendChild(b);
    return b;
  }

  #measure(): void {
    // Measure the wrapper, not the container: clientWidth/Height of the container include its padding, and an explicit
    // size must size the wrapper too, because it clips (D77).
    const f = this.#fixed;
    const box = this.#wrap.style;
    box.width = f ? `${f.w}px` : '100%';
    box.height = f ? `${f.h}px` : '100%';
    const w = f ? f.w : this.#wrap.clientWidth;
    let h = f ? f.h : this.#wrap.clientHeight;
    if (!f && h === 0 && this.#container.clientHeight > 0) {
      // Only a min-height: 100% of an auto height is 0, so use the container's content height.
      const cs = window.getComputedStyle(this.#container);
      h = Math.max(0, this.#container.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
      box.height = `${h}px`;
    }
    const dpr = window.devicePixelRatio || 1;
    if (w === this.#w && h === this.#hgt && dpr === this.#dpr) return;
    this.#w = w;
    this.#hgt = h;
    this.#dpr = dpr;
    for (const c of [this.#main, this.#over]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    this.#h.resize(w, h);
    this.requestDraw(DIRTY_ALL);
  }

  #local(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const r = this.#over.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  #cancelPress(): void {
    this.#press?.off();
    this.#press = null;
  }

  #bindInput(): void {
    const el = this.#over;
    const d = this.disposer;

    d.listen<PointerEvent>(el, 'pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      try {
        el.setPointerCapture(e.pointerId); // a fast drag past the edge never loses its release
      } catch {
        /* no active pointer with this id (a synthetic event): nothing to capture */
      }
      const p = this.#local(e);
      this.#pointers.set(e.pointerId, p);
      e.preventDefault(); // this also blocks the default focus, so focus by hand (keyboard, D66)
      this.#wrap.focus({ preventScroll: true });
      this.#cancelPress();
      if (this.#crossId !== null) {
        // A second finger ends the crosshair: pinch wins.
        this.#crossId = null;
        this.#h.leave();
      }
      if (e.pointerType === 'touch' && this.#pointers.size === 1) {
        const id = e.pointerId;
        const off = d.timeout(() => {
          this.#press = null;
          const q = this.#pointers.get(id);
          if (!q || this.#pointers.size !== 1) return;
          this.#crossId = id; // from now on this finger moves the crosshair, not the chart
          this.#h.hover(q.x, q.y);
        }, LONG_PRESS_MS);
        this.#press = { id, x: p.x, y: p.y, off };
      }
    });

    d.listen<PointerEvent>(el, 'pointermove', (e) => {
      const p = this.#local(e);
      const prev = this.#pointers.get(e.pointerId);
      if (!prev) {
        if (e.pointerType !== 'touch') this.#h.hover(p.x, p.y);
        return;
      }
      if (this.#crossId === e.pointerId) {
        this.#pointers.set(e.pointerId, p);
        this.#h.hover(p.x, p.y); // the OHLC readout is in the top legend, never under the finger (D22)
        return;
      }
      const press = this.#press;
      if (press && press.id === e.pointerId && Math.hypot(p.x - press.x, p.y - press.y) > LONG_PRESS_SLOP) {
        this.#cancelPress(); // it moved: a pan, not a long-press
      }
      if (this.#pointers.size === 1) {
        this.#h.pan(p.x - prev.x);
        if (e.pointerType === 'mouse') this.#h.hover(p.x, p.y);
      } else if (this.#pointers.size === 2) {
        const other = [...this.#pointers.entries()].find(([id]) => id !== e.pointerId)![1];
        const prevDist = Math.hypot(prev.x - other.x, prev.y - other.y);
        const dist = Math.hypot(p.x - other.x, p.y - other.y);
        const prevCx = (prev.x + other.x) / 2;
        const cx = (p.x + other.x) / 2;
        this.#h.pinch(cx, prevDist, dist);
        this.#h.pan(cx - prevCx);
      }
      this.#pointers.set(e.pointerId, p);
    });

    const end = (e: PointerEvent): void => {
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      this.#pointers.delete(e.pointerId);
      if (this.#press?.id === e.pointerId) this.#cancelPress();
      if (this.#crossId === e.pointerId) {
        this.#crossId = null;
        this.#h.leave();
      }
    };
    d.listen<PointerEvent>(el, 'pointerup', end);
    d.listen<PointerEvent>(el, 'pointercancel', end);
    d.listen<Event>(el, 'contextmenu', (e) => e.preventDefault()); // the long-press menu on mobile
    d.listen<PointerEvent>(el, 'pointerleave', (e) => {
      if (e.pointerType !== 'touch' && !this.#pointers.has(e.pointerId)) this.#h.leave();
    });

    // Keyboard, only while this chart has focus (never on window, D66). Only handled keys are taken.
    d.listen<KeyboardEvent>(this.#wrap, 'keydown', (e) => {
      const plotW = this.#plotW || this.#w;
      const a = keyAction(e, plotW);
      if (!a) return;
      e.preventDefault();
      if (a.type === 'pan') this.#h.pan(a.dx);
      else if (a.type === 'zoom') this.#h.zoom(plotW, a.factor); // anchored at the right edge: live stays in view
      else if (a.type === 'fit') this.#h.fit();
      else if (a.type === 'live') this.#h.live();
      else this.#h.leave();
    });

    d.listen<WheelEvent>(
      el,
      'wheel',
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.#hgt : 1;
        const dx = e.deltaX * unit;
        const dy = e.deltaY * unit;
        if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
          this.#h.pan(-(dx || dy));
          return;
        }
        const p = this.#local(e);
        // ctrl+wheel = a trackpad pinch (small deltas). No inertia added (D18).
        this.#h.zoom(p.x, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)));
        this.#h.hover(p.x, p.y); // the crosshair stays on the cursor
      },
      { passive: false },
    );
  }
}
