/**
 * Shared types for the async-aware tracers.
 */

export type SpanId = number;

export interface Span {
  /** Unique, monotonically increasing identifier within a tracer instance. */
  id: SpanId;
  /** Logical parent span, or null for root spans. */
  parentId: SpanId | null;
  /** Human readable frame name. */
  name: string;
  /** Start timestamp in milliseconds (tracer clock). */
  start: number;
  /** End timestamp in milliseconds, or null while the span is still open. */
  end: number | null;
  /** Depth of the span in the logical call stack (roots are 0). */
  depth: number;
  /** Whether the span completed with an error. */
  errored: boolean;
  /** Optional user supplied metadata. */
  meta?: Record<string, unknown>;
}

export interface CompletedTrace {
  spans: Span[];
  startTime: number;
  endTime: number;
}

export interface TracerOptions {
  /** High resolution clock. Defaults to performance.now() or Date.now(). */
  now?: () => number;
  /** Hard cap on recorded spans to avoid unbounded memory growth. */
  maxSpans?: number;
}

export interface TraceCallOptions {
  meta?: Record<string, unknown>;
}

/**
 * Abstraction over the mechanism used to propagate the "current span"
 * across synchronous and asynchronous boundaries.
 *
 * Node.js implements this with AsyncLocalStorage, while the browser tracer
 * relies on a Promise wrapper that captures the active span at creation time.
 */
export interface ContextStore<T> {
  /** Returns the value bound to the current execution context, if any. */
  get(): T | undefined;
  /** Runs `fn` with `value` bound as the current context. */
  run<R>(value: T, fn: () => R): R;
}
