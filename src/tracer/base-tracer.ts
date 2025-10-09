import type {
  ContextStore,
  SpanId,
  SpanRecord,
  TraceRecord,
  Tracer,
  TracerOptions,
} from './types';

const DEFAULT_MAX_SPANS = 100_000;

const defaultNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Shared span bookkeeping for all tracer implementations.
 *
 * Subclasses only need to provide a {@link ContextStore} describing how the
 * active span is propagated across async boundaries in their runtime.
 */
export abstract class BaseTracer implements Tracer {
  readonly name: string;

  protected readonly now: () => number;
  protected readonly maxSpans: number;

  private store: ContextStore | null = null;
  private spans: SpanRecord[] = [];
  private nextId: SpanId = 1;
  private dropped = 0;
  private startedAt = 0;
  private recording = false;

  constructor(options: TracerOptions = {}) {
    this.name = options.name ?? 'trace';
    this.now = options.now ?? defaultNow;
    this.maxSpans = options.maxSpans ?? DEFAULT_MAX_SPANS;
  }

  /** Creates the runtime-specific context store for a new session. */
  protected abstract createContextStore(): ContextStore;

  isRecording(): boolean {
    return this.recording;
  }

  start(): void {
    if (this.recording) {
      throw new Error(`Tracer "${this.name}" is already recording`);
    }
    this.spans = [];
    this.nextId = 1;
    this.dropped = 0;
    this.startedAt = this.now();
    this.store = this.createContextStore();
    this.recording = true;
  }

  stop(): TraceRecord {
    if (!this.recording) {
      throw new Error(`Tracer "${this.name}" is not recording`);
    }
    const endedAt = this.now();
    this.recording = false;
    this.store?.dispose();
    this.store = null;

    // Close any spans still in flight so the resulting tree is well-formed.
    for (const span of this.spans) {
      if (span.end === null) span.end = endedAt;
    }

    return {
      name: this.name,
      startedAt: this.startedAt,
      endedAt,
      spans: this.spans,
      dropped: this.dropped,
    };
  }

  trace<T>(name: string, fn: () => T, metadata?: Record<string, unknown>): T {
    const store = this.store;
    if (!this.recording || store === null) {
      return fn();
    }

    const span = this.openSpan(name, store.current(), metadata);
    if (span === null) {
      return fn();
    }

    let result: T;
    try {
      result = store.runWith(span.id, fn);
    } catch (error) {
      this.closeSpan(span);
      throw error;
    }

    if (isThenable(result)) {
      span.async = true;
      const close = (): void => this.closeSpan(span);
      result.then(close, close);
      return result;
    }

    this.closeSpan(span);
    return result;
  }

  private openSpan(
    name: string,
    parentId: SpanId | null,
    metadata?: Record<string, unknown>,
  ): SpanRecord | null {
    if (this.spans.length >= this.maxSpans) {
      this.dropped++;
      return null;
    }
    const span: SpanRecord = {
      id: this.nextId++,
      parentId,
      name,
      start: this.now(),
      end: null,
      async: false,
    };
    if (metadata !== undefined) span.metadata = metadata;
    this.spans.push(span);
    return span;
  }

  private closeSpan(span: SpanRecord): void {
    if (span.end === null) {
      span.end = this.now();
    }
  }
}
