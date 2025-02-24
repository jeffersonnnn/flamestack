/**
 * flamestack core: async-aware tracer, flame tree model, diffing,
 * and speedscope export. Rendering and framework wrappers build on
 * the data structures defined here.
 */

/** A single timed region of execution captured by the tracer. */
export interface Span {
  id: number;
  parentId: number | null;
  name: string;
  start: number;
  end: number;
}

/** Propagates the "current span" across (possibly async) execution. */
export interface ContextStore {
  get(): Span | undefined;
  run<T>(span: Span, fn: () => T): T;
}

/** Minimal structural type so we never import node:async_hooks directly. */
export interface AsyncLocalStorageLike<T> {
  getStore(): T | undefined;
  run<R>(store: T, fn: () => R): R;
}

/**
 * Node.js store backed by AsyncLocalStorage. Context survives awaits,
 * timers, and other async boundaries automatically.
 */
export function createNodeStore(als: AsyncLocalStorageLike<Span>): ContextStore {
  return {
    get: () => als.getStore(),
    run: (span, fn) => als.run(span, fn),
  };
}

/**
 * Browser-friendly store. Context is tracked for the synchronous portion
 * of a call; use Tracer#bind to carry it into continuations after an await.
 */
export function createSyncStore(): ContextStore {
  let current: Span | undefined;
  return {
    get: () => current,
    run<T>(span: Span, fn: () => T): T {
      const previous = current;
      current = span;
      try {
        return fn();
      } finally {
        current = previous;
      }
    },
  };
}

export interface TracerOptions {
  store?: ContextStore;
  now?: () => number;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function defaultNow(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

/** Records spans and stitches them into logical async call stacks. */
export class Tracer {
  private spans: Span[] = [];
  private nextId = 1;
  private readonly store: ContextStore;
  private readonly now: () => number;

  constructor(options: TracerOptions = {}) {
    this.store = options.store ?? createSyncStore();
    this.now = options.now ?? defaultNow;
  }

  /**
   * Run `fn` inside a named span. If `fn` returns a promise, the span
   * closes when the promise settles, so awaited time is attributed correctly.
   */
  trace<T>(name: string, fn: () => T): T {
    const parent = this.store.get();
    const span: Span = {
      id: this.nextId++,
      parentId: parent ? parent.id : null,
      name,
      start: this.now(),
      end: Number.NaN,
    };
    this.spans.push(span);
    const finish = (): void => {
      span.end = this.now();
    };

    let result: T;
    try {
      result = this.store.run(span, fn);
    } catch (err) {
      finish();
      throw err;
    }

    if (isPromiseLike(result)) {
      return Promise.resolve(result).finally(finish) as unknown as T;
    }
    finish();
    return result;
  }

  /** Capture the current span so a later callback runs under it. */
  bind<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    const captured = this.store.get();
    if (!captured) return fn;
    return (...args: A) => this.store.run(captured, () => fn(...args));
  }

  /** Completed spans only; in-flight spans are excluded. */
  getSpans(): Span[] {
    return this.spans.filter((s) => Number.isFinite(s.end)).map((s) => ({ ...s }));
  }

  reset(): void {
    this.spans = [];
    this.nextId = 1;
  }
}

/** Aggregated node of a flame graph: identical stacks are merged. */
export interface FlameNode {
  name: string;
  total: number;
  self: number;
  children: FlameNode[];
}

/** Length of the union of intervals, so concurrent children aren't double counted. */
function unionLength(intervals: Array<[number, number]>): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curStart, curEnd] = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    if (s <= curEnd) {
      curEnd = Math.max(curEnd, e);
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  return total + (curEnd - curStart);
}

/** Merge spans into a flame tree keyed by logical call path. */
export function buildFlameTree(spans: Span[]): FlameNode {
  const childrenOf = new Map<number | null, Span[]>();
  const known = new Set(spans.map((s) => s.id));
  for (const span of spans) {
    // Orphans (parent not completed/recorded) are promoted to roots.
    const key = span.parentId !== null && known.has(span.parentId) ? span.parentId : null;
    const list = childrenOf.get(key) ?? [];
    list.push(span);
    childrenOf.set(key, list);
  }

  const root: FlameNode = { name: '(root)', total: 0, self: 0, children: [] };

  const insert = (span: Span, into: FlameNode): void => {
    const total = span.end - span.start;
    const kids = childrenOf.get(span.id) ?? [];
    const covered = unionLength(
      kids.map((k): [number, number] => [
        Math.max(k.start, span.start),
        Math.min(k.end, span.end),
      ]).filter(([s, e]) => e > s),
    );

    let node = into.children.find((c) => c.name === span.name);
    if (!node) {
      node = { name: span.name, total: 0, self: 0, children: [] };
      into.children.push(node);
    }
    node.total += total;
    node.self += Math.max(0, total - covered);
    for (const kid of kids) insert(kid, node);
  };

  for (const span of childrenOf.get(null) ?? []) {
    insert(span, root);
    root.total += span.end - span.start;
  }
  return root;
}

/** Per-frame comparison between two traces. */
export interface DiffNode {
  name: string;
  before: number;
  after: number;
  /** Positive = regression (slower), negative = improvement. */
  delta: number;
  children: DiffNode[];
}

export function diffFlameTrees(before: FlameNode | undefined, after: FlameNode | undefined): DiffNode {
  const name = after?.name ?? before?.name ?? '(root)';
  const b = before?.total ?? 0;
  const a = after?.total ?? 0;
  const names = new Set<string>([
    ...(before?.children ?? []).map((c) => c.name),
    ...(after?.children ?? []).map((c) => c.name),
  ]);
  const children: DiffNode[] = [];
  for (const childName of names) {
    children.push(
      diffFlameTrees(
        before?.children.find((c) => c.name === childName),
        after?.children.find((c) => c.name === childName),
      ),
    );
  }
  return { name, before: b, after: a, delta: a - b, children };
}

/** Subset of the speedscope file format we emit. */
export interface SpeedscopeFile {
  $schema: string;
  shared: { frames: Array<{ name: string }> };
  profiles: Array<{
    type: 'sampled';
    name: string;
    unit: 'milliseconds';
    startValue: number;
    endValue: number;
    samples: number[][];
    weights: number[];
  }>;
  name: string;
  exporter: string;
}

/**
 * Export a flame tree as a speedscope "sampled" profile. Each node's self
 * time becomes one weighted sample, which is always valid even when async
 * spans overlap (unlike evented profiles, which require strict nesting).
 */
export function toSpeedscope(root: FlameNode, name = 'flamestack trace'): SpeedscopeFile {
  const frames: Array<{ name: string }> = [];
  const frameIndex = new Map<string, number>();
  const samples: number[][] = [];
  const weights: number[] = [];

  const indexOf = (frameName: string): number => {
    let idx = frameIndex.get(frameName);
    if (idx === undefined) {
      idx = frames.length;
      frames.push({ name: frameName });
      frameIndex.set(frameName, idx);
    }
    return idx;
  };

  const walk = (node: FlameNode, stack: number[]): void => {
    const here = [...stack, indexOf(node.name)];
    if (node.self > 0) {
      samples.push(here);
      weights.push(node.self);
    }
    for (const child of node.children) walk(child, here);
  };
  for (const child of root.children) walk(child, []);

  const total = weights.reduce((sum, w) => sum + w, 0);
  return {
    $schema: 'https://www.speedscope.app/file-format-schema.json',
    shared: { frames },
    profiles: [
      { type: 'sampled', name, unit: 'milliseconds', startValue: 0, endValue: total, samples, weights },
    ],
    name,
    exporter: 'flamestack',
  };
}
