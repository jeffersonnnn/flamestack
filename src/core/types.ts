/**
 * Core data model shared by the tracer, importers/exporters and renderers.
 *
 * A {@link Trace} is a flat list of {@link SpanRecord}s captured at runtime.
 * Renderers never consume spans directly; they operate on an aggregated
 * {@link FrameNode} tree produced by `buildFrameTree`.
 */

/** Milliseconds, as returned by `performance.now()` or `process.hrtime` converted to ms. */
export type Timestamp = number;

/** Identity of a logical stack frame. */
export interface FrameInfo {
  /** Function or span name shown in the graph. */
  name: string;
  /** Optional source location, used for tooltips and frame identity. */
  file?: string;
  line?: number;
  column?: number;
}

/** A single traced invocation, sync or async. */
export interface SpanRecord {
  /** Unique id within the owning trace. */
  id: number;
  /** Id of the logical parent span, or `null` for top-level spans. */
  parentId: number | null;
  frame: FrameInfo;
  start: Timestamp;
  /** `null` while the span is still pending (e.g. unresolved promise). */
  end: Timestamp | null;
  /** Whether this span crossed an async boundary relative to its parent. */
  async: boolean;
}

/** A complete capture session. */
export interface Trace {
  id: string;
  name: string;
  startTime: Timestamp;
  endTime: Timestamp;
  spans: SpanRecord[];
  /** Free-form metadata, e.g. runtime, user agent, importer source. */
  meta?: Record<string, string | number | boolean>;
}

/** Aggregated node of the flame/icicle tree. Identical call paths are merged. */
export interface FrameNode {
  /** Stable identity derived from {@link FrameInfo}. */
  key: string;
  frame: FrameInfo;
  /** Time spent in this frame excluding children. */
  selfTime: number;
  /** Time spent in this frame including children. */
  totalTime: number;
  /** Number of spans merged into this node. */
  count: number;
  depth: number;
  parent: FrameNode | null;
  children: FrameNode[];
}

/** Flame graphs grow upward from the root, icicle graphs hang downward. */
export type GraphOrientation = 'flame' | 'icicle';
