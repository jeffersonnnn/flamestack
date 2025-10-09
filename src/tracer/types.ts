/**
 * Identifier assigned to every span recorded by a tracer.
 * Ids are monotonically increasing within a single trace session.
 */
export type SpanId = number;

/**
 * A single logical call captured by the tracer.
 *
 * Spans form a tree through `parentId`. For async work, the parent is the
 * span that was active when the async operation was *scheduled*, not the
 * span that happens to be on the native stack when it resumes.
 */
export interface SpanRecord {
  id: SpanId;
  parentId: SpanId | null;
  name: string;
  /** High resolution start timestamp in milliseconds. */
  start: number;
  /** High resolution end timestamp in milliseconds, or null while running. */
  end: number | null;
  /** True when the traced function returned a thenable. */
  async: boolean;
  metadata?: Record<string, unknown>;
}

/**
 * The result of a completed trace session.
 */
export interface TraceRecord {
  name: string;
  startedAt: number;
  endedAt: number | null;
  spans: SpanRecord[];
  /** Number of spans discarded because `maxSpans` was exceeded. */
  dropped: number;
}

export interface TracerOptions {
  /** Human readable name attached to the produced trace. */
  name?: string;
  /** Clock used for timestamps. Defaults to `performance.now`. */
  now?: () => number;
  /** Upper bound on recorded spans to protect memory. Defaults to 100_000. */
  maxSpans?: number;
}

/**
 * Abstraction over the runtime mechanism used to propagate the active span
 * across async boundaries.
 *
 * Node.js implements this with `AsyncLocalStorage`; the browser implements it
 * by wrapping Promise callbacks. Keeping this behind an interface lets
 * `BaseTracer` own all span bookkeeping while runtimes only deal with
 * context propagation.
 */
export interface ContextStore {
  /** Returns the id of the span active in the current async context. */
  current(): SpanId | null;
  /** Runs `fn` with `spanId` as the active span for it and all async work it schedules. */
  runWith<T>(spanId: SpanId, fn: () => T): T;
  /** Tears down any global hooks installed by the store. */
  dispose(): void;
}

export interface Tracer {
  readonly name: string;
  start(): void;
  stop(): TraceRecord;
  isRecording(): boolean;
  trace<T>(name: string, fn: () => T, metadata?: Record<string, unknown>): T;
}
