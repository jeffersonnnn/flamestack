/**
 * Shared types for the async-aware tracer.
 *
 * The tracer records spans: named, timed regions of execution that may be
 * nested logically across async boundaries. Environment-specific tracers
 * (AsyncLocalStorage on Node, a Promise wrapper in the browser) only differ
 * in how they propagate the "current span" through async continuations.
 */

/** Opaque numeric identifier for a recorded span. */
export type SpanId = number;

/** Lifecycle status of a span. */
export type SpanStatus = 'open' | 'ok' | 'error';

/** A single recorded span. Times are in milliseconds from the tracer clock. */
export interface SpanRecord {
  /** Unique id within a single tracer session. */
  id: SpanId;
  /** Id of the logical parent span, or null for a root span. */
  parentId: SpanId | null;
  /** Human-readable frame name, e.g. a function or operation label. */
  name: string;
  /** Optional category used for coloring and filtering (e.g. "db", "http"). */
  category?: string;
  /** Start timestamp. */
  start: number;
  /** End timestamp, or null while the span is still open. */
  end: number | null;
  /** Final status of the span. */
  status: SpanStatus;
  /** True when the traced function returned a thenable. */
  async: boolean;
}

/** Monotonic clock abstraction so tests can inject deterministic time. */
export interface Clock {
  now(): number;
}

/** Receives spans as they complete; useful for streaming to a renderer. */
export type SpanSink = (span: Readonly<SpanRecord>) => void;

/** Options accepted by every tracer implementation. */
export interface TracerOptions {
  /** Clock used for timestamps. Defaults to performance.now / Date.now. */
  clock?: Clock;
  /** Maximum number of spans to retain before dropping new ones. */
  maxSpans?: number;
  /** Optional callback invoked whenever a span is closed. */
  onSpanEnd?: SpanSink;
}

/** Per-call options for a traced region. */
export interface SpanOptions {
  category?: string;
}

/** Public surface shared by all tracer implementations. */
export interface Tracer {
  /** Run `fn` inside a new span named `name`. Works for sync and async functions. */
  trace<T>(name: string, fn: () => T, options?: SpanOptions): T;
  /** Wrap a function so every invocation is traced under `name`. */
  wrap<A extends unknown[], R>(name: string, fn: (...args: A) => R, options?: SpanOptions): (...args: A) => R;
  /** Snapshot of all spans recorded so far. */
  getSpans(): readonly SpanRecord[];
  /** Number of spans dropped because `maxSpans` was exceeded. */
  readonly droppedCount: number;
  /** Clear all recorded spans and reset id allocation. */
  reset(): void;
}
