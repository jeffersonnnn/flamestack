import type {
  Clock,
  SpanId,
  SpanOptions,
  SpanRecord,
  SpanSink,
  Tracer,
  TracerOptions,
} from './types';

const DEFAULT_MAX_SPANS = 100_000;

/** Default clock: high-resolution when available, falling back to Date.now. */
export const defaultClock: Clock = {
  now(): number {
    const perf = (globalThis as { performance?: { now(): number } }).performance;
    return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
  },
};

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Common span bookkeeping shared by environment-specific tracers.
 *
 * Subclasses only need to implement context propagation: how to read the
 * active span and how to run a callback with a given span marked as active
 * such that async continuations inherit it.
 */
export abstract class BaseTracer implements Tracer {
  protected readonly clock: Clock;
  protected readonly maxSpans: number;
  private readonly onSpanEnd: SpanSink | undefined;
  private spans: SpanRecord[] = [];
  private nextId: SpanId = 1;
  private dropped = 0;

  constructor(options: TracerOptions = {}) {
    this.clock = options.clock ?? defaultClock;
    this.maxSpans = options.maxSpans ?? DEFAULT_MAX_SPANS;
    this.onSpanEnd = options.onSpanEnd;
  }

  /** Return the id of the span active in the current logical context. */
  protected abstract currentSpanId(): SpanId | undefined;

  /** Run `fn` with `spanId` as the active span for it and its continuations. */
  protected abstract runWithSpan<T>(spanId: SpanId, fn: () => T): T;

  get droppedCount(): number {
    return this.dropped;
  }

  trace<T>(name: string, fn: () => T, options: SpanOptions = {}): T {
    const span = this.openSpan(name, options);
    if (!span) {
      return fn();
    }

    let result: T;
    try {
      result = this.runWithSpan(span.id, fn);
    } catch (err) {
      this.closeSpan(span, 'error');
      throw err;
    }

    if (isThenable(result)) {
      span.async = true;
      result.then(
        () => this.closeSpan(span, 'ok'),
        () => this.closeSpan(span, 'error'),
      );
      return result;
    }

    this.closeSpan(span, 'ok');
    return result;
  }

  wrap<A extends unknown[], R>(
    name: string,
    fn: (...args: A) => R,
    options?: SpanOptions,
  ): (...args: A) => R {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const tracer = this;
    return function wrapped(this: unknown, ...args: A): R {
      return tracer.trace(name, () => fn.apply(this, args), options);
    };
  }

  getSpans(): readonly SpanRecord[] {
    return this.spans.slice();
  }

  reset(): void {
    this.spans = [];
    this.nextId = 1;
    this.dropped = 0;
  }

  private openSpan(name: string, options: SpanOptions): SpanRecord | null {
    if (this.spans.length >= this.maxSpans) {
      this.dropped++;
      return null;
    }
    const span: SpanRecord = {
      id: this.nextId++,
      parentId: this.currentSpanId() ?? null,
      name,
      start: this.clock.now(),
      end: null,
      status: 'open',
      async: false,
    };
    if (options.category !== undefined) {
      span.category = options.category;
    }
    this.spans.push(span);
    return span;
  }

  private closeSpan(span: SpanRecord, status: 'ok' | 'error'): void {
    if (span.end !== null) return;
    span.end = this.clock.now();
    span.status = status;
    if (this.onSpanEnd) {
      try {
        this.onSpanEnd(span);
      } catch {
        // Sinks must never break the traced program.
      }
    }
  }
}
