import { BaseTracer, type ContextStore } from './base-tracer';
import type { SpanRecord, TracerOptions } from './types';

type Then = Promise<unknown>['then'];

let patchRefCount = 0;
let originalThen: Then | undefined;
let activeStore: PromiseContextStore | undefined;

function bindCallback<T extends (...args: never[]) => unknown>(
  store: PromiseContextStore,
  callback: T | null | undefined,
): T | null | undefined {
  if (typeof callback !== 'function') return callback;
  const captured = store.get();
  if (!captured) return callback;
  return function bound(this: unknown, ...args: Parameters<T>) {
    return store.run(captured, () => callback.apply(this, args));
  } as unknown as T;
}

/**
 * ContextStore for environments without AsyncLocalStorage.
 *
 * The current span is kept in a synchronous slot. While installed,
 * Promise.prototype.then is wrapped so continuations run with the span
 * that was active when they were registered, which covers `await` too.
 */
class PromiseContextStore implements ContextStore<SpanRecord> {
  private current: SpanRecord | undefined;
  private installed = false;

  constructor() {
    this.install();
  }

  get(): SpanRecord | undefined {
    return this.current;
  }

  run<R>(value: SpanRecord, fn: () => R): R {
    const previous = this.current;
    this.current = value;
    try {
      return fn();
    } finally {
      this.current = previous;
    }
  }

  dispose(): void {
    if (!this.installed) return;
    this.installed = false;
    if (activeStore === this) activeStore = undefined;
    patchRefCount--;
    if (patchRefCount === 0 && originalThen) {
      Promise.prototype.then = originalThen;
      originalThen = undefined;
    }
  }

  private install(): void {
    this.installed = true;
    activeStore = this;
    patchRefCount++;
    if (patchRefCount > 1) return;

    const nativeThen = Promise.prototype.then;
    originalThen = nativeThen;
    Promise.prototype.then = function patchedThen(
      this: Promise<unknown>,
      onFulfilled?: ((value: unknown) => unknown) | null,
      onRejected?: ((reason: unknown) => unknown) | null,
    ) {
      const store = activeStore;
      if (!store) return nativeThen.call(this, onFulfilled, onRejected);
      return nativeThen.call(
        this,
        bindCallback(store, onFulfilled),
        bindCallback(store, onRejected),
      );
    } as Then;
  }
}

/**
 * Async-aware tracer for browsers. Uses a Promise wrapper to carry the
 * active span across microtask boundaries.
 */
export class BrowserTracer extends BaseTracer {
  protected readonly store: ContextStore<SpanRecord> = new PromiseContextStore();

  constructor(options: TracerOptions = {}) {
    super(options);
  }
}

export function createBrowserTracer(options?: TracerOptions): BrowserTracer {
  return new BrowserTracer(options);
}
