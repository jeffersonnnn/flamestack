import type { SpanRecord, Trace, TracerOptions } from './types';

/**
 * Minimal abstraction over an async context propagation mechanism.
 *
 * Node.js implements this with AsyncLocalStorage while the browser
 * implementation relies on a synchronous slot combined with a Promise
 * wrapper that re-binds continuations to the span active at registration.
 */
export interface ContextStore<T> {
  /** Returns the value bound to the current logical execution context. */
  get(): T | undefined;
  /** Runs `fn` with `value` bound as the current context value. */
  run<R>(value: T, fn: () => R): R;
  /** Optional hook for releasing global resources (patches, storages). */
  dispose?(): void;
}

const DEFAULT_MAX_SPANS = 100_000;

function defaultClock(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  );
}

/**
 * Shared span bookkeeping for all tracer implementations.
 *
 * Subclasses only need to supply a {@link ContextStore}; span creation,
 * completion of sync/async work and trace collection live here so the
 * environment-specific tracers no longer duplicate that logic.
 */
export abstract class BaseTracer {
  protected abstract readonly store: ContextStore<SpanRecord>;

  private spans: SpanRecord[] = [];
  private nextId = 1;
  private origin: number;
  private dropped = 0;
  private readonly clock: () => number;
  private readonly maxSpans: number;

  constructor(protected readonly options: TracerOptions = {}) {
    this.clock = options.clock ?? defaultClock;
    this.maxSpans = options.maxSpans ?? DEFAULT_MAX_SPANS;
    this.origin = this.clock();
  }

  /** Milliseconds elapsed since the tracer was created or last reset. */
  protected now(): number {
    return this.clock() - this.origin;
  }

  /** The span associated with the current logical call stack, if any. */
  currentSpan(): SpanRecord | undefined {
    return this.store.get();
  }

  /**
   * Executes `fn` inside a new span named `name`. If `fn` returns a
   * thenable, the span ends when it settles; otherwise it ends synchronously.
   */
  trace<R>(name: string, fn: () => R): R {
    const span = this.openSpan(name);
    if (!span) {
      return fn();
    }

    let result: R;
    try {
      result = this.store.run(span, fn);
    } catch (error) {
      this.closeSpan(span, true);
      throw error;
    }

    if (isThenable(result)) {
      result.then(
        () => this.closeSpan(span, false),
        () => this.closeSpan(span, true),
      );
    } else {
      this.closeSpan(span, false);
    }
    return result;
  }

  /** Returns a function that traces every invocation of `fn` under `name`. */
  wrap<A extends unknown[], R>(name: string, fn: (...args: A) => R): (...args: A) => R {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const tracer = this;
    return function wrapped(this: unknown, ...args: A): R {
      return tracer.trace(name, () => fn.apply(this, args));
    };
  }

  /** Snapshot of all spans recorded so far. Open spans have `end` unset. */
  collect(): Trace {
    const spans = this.spans.map((span) => ({ ...span }));
    let endTime = 0;
    for (const span of spans) {
      const end = span.end ?? span.start;
      if (end > endTime) endTime = end;
    }
    return {
      spans,
      startTime: 0,
      endTime,
      droppedSpans: this.dropped,
    };
  }

  /** Clears recorded spans and restarts the clock origin. */
  reset(): void {
    this.spans = [];
    this.nextId = 1;
    this.dropped = 0;
    this.origin = this.clock();
  }

  /** Releases environment resources held by the context store. */
  dispose(): void {
    this.store.dispose?.();
  }

  private openSpan(name: string): SpanRecord | undefined {
    if (this.spans.length >= this.maxSpans) {
      this.dropped++;
      return undefined;
    }
    const parent = this.store.get();
    const span: SpanRecord = {
      id: this.nextId++,
      parentId: parent ? parent.id : null,
      name,
      start: this.now(),
    };
    this.spans.push(span);
    return span;
  }

  private closeSpan(span: SpanRecord, errored: boolean): void {
    if (span.end !== undefined) return;
    span.end = this.now();
    if (errored) span.error = true;
  }
}
