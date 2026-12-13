// Disposer: every listener, timer, animation frame and observer is registered here, so destroy() can free
// all of them and debugStats() can prove it (CLAUDE.md rule 5). Structural types only, so Node can test it.

// `any` here only so both DOM targets and Node's EventTarget fit one structural type.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyListener = (e: any) => void;

export interface Listenable {
  addEventListener(type: string, fn: AnyListener, opts?: AddEventListenerOptionsLike): void;
  removeEventListener(type: string, fn: AnyListener, opts?: AddEventListenerOptionsLike): void;
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  requestFrame(fn: (t: number) => void): number;
  cancelFrame(id: number): void;
}

export interface DisposerStats {
  listeners: number;
  timers: number;
  rafs: number;
  observers: number;
}

export class Disposer {
  #sched: Scheduler;
  #listeners = new Set<() => void>();
  #timers = new Map<number, () => void>();
  #rafs = new Map<number, () => void>();
  #observers = new Set<() => void>();
  #disposed = false;

  constructor(sched: Scheduler) {
    this.#sched = sched;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** addEventListener, tracked. Returns a remover. */
  listen<E>(target: Listenable, type: string, fn: (e: E) => void, opts?: AddEventListenerOptionsLike): () => void {
    if (this.#disposed) return () => {};
    const f = fn as AnyListener;
    target.addEventListener(type, f, opts);
    const off = (): void => {
      if (this.#listeners.delete(off)) target.removeEventListener(type, f, opts);
    };
    this.#listeners.add(off);
    return off;
  }

  timeout(fn: () => void, ms: number): () => void {
    if (this.#disposed) return () => {};
    const id = this.#sched.setTimeout(() => {
      this.#timers.delete(id);
      fn();
    }, ms);
    const off = (): void => {
      if (this.#timers.delete(id)) this.#sched.clearTimeout(id);
    };
    this.#timers.set(id, off);
    return off;
  }

  /** One animation frame; the count drops when it fires. */
  frame(fn: (t: number) => void): () => void {
    if (this.#disposed) return () => {};
    const id = this.#sched.requestFrame((t) => {
      this.#rafs.delete(id);
      fn(t);
    });
    const off = (): void => {
      if (this.#rafs.delete(id)) this.#sched.cancelFrame(id);
    };
    this.#rafs.set(id, off);
    return off;
  }

  observe(obs: { disconnect(): void }): void {
    if (this.#disposed) {
      obs.disconnect();
      return;
    }
    const off = (): void => {
      if (this.#observers.delete(off)) obs.disconnect();
    };
    this.#observers.add(off);
  }

  stats(): DisposerStats {
    return { listeners: this.#listeners.size, timers: this.#timers.size, rafs: this.#rafs.size, observers: this.#observers.size };
  }

  /** Idempotent. */
  dispose(): void {
    this.#disposed = true;
    for (const off of [...this.#listeners]) off();
    for (const off of [...this.#timers.values()]) off();
    for (const off of [...this.#rafs.values()]) off();
    for (const off of [...this.#observers]) off();
  }
}

export interface AddEventListenerOptionsLike {
  passive?: boolean;
  capture?: boolean;
}
