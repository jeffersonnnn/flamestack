/**
 * Node.js tracer that uses AsyncLocalStorage to keep track of the logical
 * call stack across `await` boundaries, timers and other async resources.
 *
 * The tracer records spans (enter/exit pairs). Each span has a parent that is
 * resolved from the active async context rather than the synchronous JS stack.
 * Interleaved async work is therefore attributed to the correct caller.
 *
 * `node:async_hooks` is loaded lazily via `NodeTracer.create()`, so importing
 * this module does not break browser bundles.
 */

import type { AsyncLocalStorage as AsyncLocalStorageType } from 'node:async_hooks';

export interface NodeTracerOptions {
  /** Name used for the synthetic root span. Defaults to `(root)`. */
  rootName?: string;
  /** Maximum number of spans to keep before new ones are dropped. */
  maxSpans?: number;
  /** Custom clock in milliseconds. Defaults to a high resolution clock. */
  now?: () => number;
}

export interface AsyncSpanRecord {
  id: number;
  parentId: number | null;
  name: string;
  start: number;
  /** `null` while the span is still running. */
  end: number | null;
  depth: number;
  errored: boolean;
}

export interface CollapsedStack {
  /** Frame names from outermost to innermost. */
  stack: string[];
  /** Self time in milliseconds. */
  selfTime: number;
}

interface SpanContext {
  spanId: number;
  depth: number;
}

const ROOT_ID = 0;

function defaultClock(): () => number {
  const proc = (globalThis as { process?: { hrtime?: { bigint?: () => bigint } } }).process;
  const hr = proc?.hrtime?.bigint;
  if (typeof hr === 'function') {
    const origin = hr();
    return () => Number(hr() - origin) / 1e6;
  }
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return () => performance.now();
  }
  return () => Date.now();
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function isNodeEnvironment(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  return typeof proc?.versions?.node === 'string';
}

export class NodeTracer {
  private readonly storage: AsyncLocalStorageType<SpanContext>;
  private readonly now: () => number;
  private readonly maxSpans: number;
  private readonly rootName: string;
  private spans = new Map<number, AsyncSpanRecord>();
  private nextId = ROOT_ID + 1;
  private dropped = 0;
  private enabled = true;

  /**
   * Prefer `NodeTracer.create()` unless you already have an
   * `AsyncLocalStorage` instance (e.g. for testing).
   */
  constructor(storage: AsyncLocalStorageType<SpanContext>, options: NodeTracerOptions = {}) {
    this.storage = storage;
    this.now = options.now ?? defaultClock();
    this.maxSpans = options.maxSpans ?? 100_000;
    this.rootName = options.rootName ?? '(root)';
    this.resetRoot();
  }

  static async create(options: NodeTracerOptions = {}): Promise<NodeTracer> {
    if (!isNodeEnvironment()) {
      throw new Error('NodeTracer requires a Node.js runtime with AsyncLocalStorage support');
    }
    const hooks = await import('node:async_hooks');
    return new NodeTracer(new hooks.AsyncLocalStorage<SpanContext>(), options);
  }

  /** Run `fn` inside a new span named `name`. Works for sync and async functions. */
  trace<T>(name: string, fn: () => T): T {
    if (!this.enabled) return fn();

    const parent = this.storage.getStore();
    const parentId = parent?.spanId ?? ROOT_ID;
    const depth = (parent?.depth ?? 0) + 1;

    if (this.spans.size >= this.maxSpans) {
      this.dropped++;
      return fn();
    }

    const span: AsyncSpanRecord = {
      id: this.nextId++,
      parentId,
      name,
      start: this.now(),
      end: null,
      depth,
      errored: false,
    };
    this.spans.set(span.id, span);

    const finish = (errored: boolean): void => {
      span.end = this.now();
      span.errored = errored;
    };

    return this.storage.run({ spanId: span.id, depth }, () => {
      let result: T;
      try {
        result = fn();
      } catch (err) {
        finish(true);
        throw err;
      }
      if (isPromiseLike(result)) {
        return Promise.resolve(result).then(
          (value) => {
            finish(false);
            return value;
          },
          (err: unknown) => {
            finish(true);
            throw err;
          },
        ) as unknown as T;
      }
      finish(false);
      return result;
    });
  }

  /** Return a wrapped version of `fn` that is traced on every call. */
  wrap<A extends unknown[], R>(name: string, fn: (...args: A) => R): (...args: A) => R {
    const tracer = this;
    return function traced(this: unknown, ...args: A): R {
      return tracer.trace(name, () => fn.apply(this, args));
    };
  }

  /** Name of the innermost active span in the current async context. */
  currentFrame(): string | null {
    const ctx = this.storage.getStore();
    if (!ctx) return null;
    return this.spans.get(ctx.spanId)?.name ?? null;
  }

  /** Logical stack (outermost first) for the current async context. */
  currentStack(): string[] {
    const stack: string[] = [];
    let id: number | null = this.storage.getStore()?.spanId ?? null;
    while (id !== null && id !== ROOT_ID) {
      const span = this.spans.get(id);
      if (!span) break;
      stack.push(span.name);
      id = span.parentId;
    }
    return stack.reverse();
  }

  enable(): void {
    this.enabled = true;
  }

  disable(): void {
    this.enabled = false;
  }

  get droppedSpans(): number {
    return this.dropped;
  }

  /** Copy of all recorded spans, excluding the synthetic root. */
  snapshot(): AsyncSpanRecord[] {
    const out: AsyncSpanRecord[] = [];
    for (const span of this.spans.values()) {
      if (span.id !== ROOT_ID) out.push({ ...span });
    }
    return out;
  }

  /**
   * Convert finished spans into collapsed stacks with self time.
   * Self time = span duration minus the duration of its direct children,
   * clamped to zero since async children may overlap with each other.
   */
  toCollapsedStacks(): CollapsedStack[] {
    const childTime = new Map<number, number>();
    for (const span of this.spans.values()) {
      if (span.id === ROOT_ID || span.end === null || span.parentId === null) continue;
      const dur = span.end - span.start;
      childTime.set(span.parentId, (childTime.get(span.parentId) ?? 0) + dur);
    }

    const merged = new Map<string, CollapsedStack>();
    for (const span of this.spans.values()) {
      if (span.id === ROOT_ID || span.end === null) continue;
      const self = Math.max(0, span.end - span.start - (childTime.get(span.id) ?? 0));
      const stack = this.stackFor(span.id);
      const key = stack.join('\u0000');
      const existing = merged.get(key);
      if (existing) {
        existing.selfTime += self;
      } else {
        merged.set(key, { stack, selfTime: self });
      }
    }
    return [...merged.values()];
  }

  /** Clear all recorded spans. Active spans continue but are not re-recorded. */
  reset(): void {
    this.spans.clear();
    this.nextId = ROOT_ID + 1;
    this.dropped = 0;
    this.resetRoot();
  }

  private stackFor(spanId: number): string[] {
    const stack: string[] = [];
    let id: number | null = spanId;
    while (id !== null && id !== ROOT_ID) {
      const span = this.spans.get(id);
      if (!span) break;
      stack.push(span.name);
      id = span.parentId;
    }
    stack.push(this.rootName);
    return stack.reverse();
  }

  private resetRoot(): void {
    const t = this.now();
    this.spans.set(ROOT_ID, {
      id: ROOT_ID,
      parentId: null,
      name: this.rootName,
      start: t,
      end: null,
      depth: 0,
      errored: false,
    });
  }
}
