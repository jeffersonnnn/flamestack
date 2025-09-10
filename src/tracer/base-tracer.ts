import type {
  CompletedTrace,
  ContextStore,
  Span,
  SpanId,
  TraceCallOptions,
  TracerOptions,
} from './types';

const DEFAULT_MAX_SPANS = 100_000;

function defaultNow(): () => number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return () => performance.now();
  }
  return () => Date.now();
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Environment-agnostic tracer core.
 *
 * Span bookkeeping lives here; how the active span is propagated across
 * async boundaries is delegated to a {@link ContextStore} supplied by the
 * concrete subclass.
 */
export abstract class BaseTracer {
  protected readonly now: () => number;
  protected readonly maxSpans: number;

  private readonly store: ContextStore<Span>;
  private spans: Span[] = [];
  private nextId: SpanId = 1;
  private dropped = 0;

  protected constructor(store: ContextStore<Span>, options: TracerOptions = {}) {
    this.store = store;
    this.now = options.now ?? defaultNow();
    this.maxSpans = options.maxSpans ?? DEFAULT_MAX_SPANS;
  }

  /** The span bound to the current execution context, if any. */
  get currentSpan(): Span | undefined {
    return this.store.get();
  }

  /** Number of spans discarded because `maxSpans` was exceeded. */
  get droppedSpans(): number {
    return this.dropped;
  }

  /**
   * Runs `fn` inside a new span. Works for both synchronous functions and
   * functions returning promises; in the latter case the span is closed when
   * the promise settles.
   */
  trace<R>(name: string, fn: () => R, options: TraceCallOptions = {}): R {
    const span = this.openSpan(name, options.meta);
    if (!span) {
      return fn();
    }

    let result: R;
    try {
      result = this.store.run(span, fn);
    } catch (err) {
      this.closeSpan(span, true);
      throw err;
    }

    if (isPromiseLike(result)) {
      return Promise.resolve(result).then(
        (value) => {
          this.closeSpan(span, false);
          return value;
        },
        (err: unknown) => {
          this.closeSpan(span, true);
          throw err;
        },
      ) as unknown as R;
    }

    this.closeSpan(span, false);
    return result;
  }

  /** Wraps a function so every invocation is traced under `name`. */
  wrap<A extends unknown[], R>(
    name: string,
    fn: (...args: A) => R,
    options?: TraceCallOptions,
  ): (...args: A) => R {
    const tracer = this;
    return function wrapped(this: unknown, ...args: A): R {
      return tracer.trace(name, () => fn.apply(this, args), options);
    };
  }

  /** Returns a copy of all recorded spans and the overall time range. */
  snapshot(): CompletedTrace {
    const spans = this.spans.map((s) => ({ ...s, meta: s.meta ? { ...s.meta } : undefined }));
    if (spans.length === 0) {
      const t = this.now();
      return { spans, startTime: t, endTime: t };
    }

    let startTime = Infinity;
    let endTime = -Infinity;
    const fallbackEnd = this.now();
    for (const span of spans) {
      if (span.start < startTime) startTime = span.start;
      const end = span.end ?? fallbackEnd;
      if (end > endTime) endTime = end;
    }
    return { spans, startTime, endTime };
  }

  /** Clears all recorded spans. Open spans keep running but are forgotten. */
  reset(): void {
    this.spans = [];
    this.dropped = 0;
  }

  private openSpan(name: string, meta?: Record<string, unknown>): Span | null {
    if (this.spans.length >= this.maxSpans) {
      this.dropped++;
      return null;
    }
    const parent = this.store.get();
    const span: Span = {
      id: this.nextId++,
      parentId: parent ? parent.id : null,
      name,
      start: this.now(),
      end: null,
      depth: parent ? parent.depth + 1 : 0,
      errored: false,
      meta,
    };
    this.spans.push(span);
    return span;
  }

  private closeSpan(span: Span, errored: boolean): void {
    if (span.end !== null) return;
    span.end = this.now();
    span.errored = errored;
  }
}
