/**
 * Browser tracer.
 *
 * Browsers have no AsyncLocalStorage, so logical call stacks are rebuilt by
 * capturing the active span whenever an async continuation is *registered*
 * (Promise#then, setTimeout, queueMicrotask) and restoring it when that
 * continuation *runs*.
 *
 * Limitation: native `await` does not go through `Promise.prototype.then`,
 * so code after an `await` loses the implicit context. The scope object
 * passed to traced functions carries an explicit parent, so nested work
 * stays correctly attributed when you call `scope.trace(...)`.
 */

export interface BrowserTracerOptions {
  /** High resolution clock. Defaults to performance.now() or Date.now(). */
  now?: () => number;
  /** Also propagate context through setTimeout and queueMicrotask. */
  patchTimers?: boolean;
  /** Hard cap on recorded spans to avoid unbounded memory growth. */
  maxSpans?: number;
}

export interface RecordedSpan {
  id: number;
  parentId: number | null;
  name: string;
  start: number;
  end: number;
  async: boolean;
  error: boolean;
}

export interface TraceScope {
  readonly spanId: number;
  trace<T>(name: string, fn: (scope: TraceScope) => T): T;
}

interface SpanContext {
  id: number;
  name: string;
  parent: SpanContext | null;
}

type AnyFn = (...args: any[]) => any;

let activeContext: SpanContext | null = null;

function defaultClock(): () => number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return () => performance.now();
  }
  return () => Date.now();
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  );
}

function bindToContext<F>(fn: F, ctx: SpanContext | null): F {
  if (typeof fn !== 'function') return fn;
  const original = fn as unknown as AnyFn;
  const bound = function (this: unknown, ...args: unknown[]) {
    const previous = activeContext;
    activeContext = ctx;
    try {
      return original.apply(this, args);
    } finally {
      activeContext = previous;
    }
  };
  return bound as unknown as F;
}

export class BrowserTracer {
  private readonly now: () => number;
  private readonly patchTimers: boolean;
  private readonly maxSpans: number;
  private spans: RecordedSpan[] = [];
  private nextId = 1;
  private installed = false;
  private dropped = 0;

  private originalThen: typeof Promise.prototype.then | null = null;
  private originalSetTimeout: typeof setTimeout | null = null;
  private originalQueueMicrotask: typeof queueMicrotask | null = null;

  constructor(options: BrowserTracerOptions = {}) {
    this.now = options.now ?? defaultClock();
    this.patchTimers = options.patchTimers ?? true;
    this.maxSpans = options.maxSpans ?? 100_000;
  }

  /** Patch global async primitives so continuations inherit the active span. */
  install(): void {
    if (this.installed) return;
    this.installed = true;

    const originalThen = Promise.prototype.then;
    this.originalThen = originalThen;
    Promise.prototype.then = function patchedThen(this: Promise<unknown>, onFulfilled?: any, onRejected?: any) {
      const ctx = activeContext;
      return originalThen.call(this, bindToContext(onFulfilled, ctx), bindToContext(onRejected, ctx));
    } as typeof Promise.prototype.then;

    if (!this.patchTimers) return;

    const g = globalThis as any;
    if (typeof g.setTimeout === 'function') {
      const originalSetTimeout = g.setTimeout as typeof setTimeout;
      this.originalSetTimeout = originalSetTimeout;
      g.setTimeout = function patchedSetTimeout(handler: unknown, timeout?: number, ...args: unknown[]) {
        const wrapped = bindToContext(handler, activeContext);
        return (originalSetTimeout as AnyFn).call(g, wrapped, timeout, ...args);
      };
    }
    if (typeof g.queueMicrotask === 'function') {
      const originalQueueMicrotask = g.queueMicrotask as typeof queueMicrotask;
      this.originalQueueMicrotask = originalQueueMicrotask;
      g.queueMicrotask = function patchedQueueMicrotask(cb: VoidFunction) {
        return originalQueueMicrotask.call(g, bindToContext(cb, activeContext));
      };
    }
  }

  /** Restore every patched global. Safe to call multiple times. */
  uninstall(): void {
    if (!this.installed) return;
    const g = globalThis as any;
    if (this.originalThen) Promise.prototype.then = this.originalThen;
    if (this.originalSetTimeout) g.setTimeout = this.originalSetTimeout;
    if (this.originalQueueMicrotask) g.queueMicrotask = this.originalQueueMicrotask;
    this.originalThen = null;
    this.originalSetTimeout = null;
    this.originalQueueMicrotask = null;
    this.installed = false;
  }

  get isInstalled(): boolean {
    return this.installed;
  }

  /** Run `fn` as a span parented to whatever span is currently active. */
  trace<T>(name: string, fn: (scope: TraceScope) => T): T {
    return this.runSpan(name, activeContext, fn);
  }

  /** Bind a callback to the currently active span for later invocation. */
  bind<F extends AnyFn>(fn: F): F {
    return bindToContext(fn, activeContext);
  }

  /** Name of the implicit stack at this point, outermost first. */
  currentStack(): string[] {
    const stack: string[] = [];
    for (let ctx = activeContext; ctx; ctx = ctx.parent) stack.push(ctx.name);
    return stack.reverse();
  }

  getSpans(): readonly RecordedSpan[] {
    return this.spans;
  }

  get droppedSpans(): number {
    return this.dropped;
  }

  reset(): void {
    this.spans = [];
    this.nextId = 1;
    this.dropped = 0;
  }

  private runSpan<T>(name: string, parent: SpanContext | null, fn: (scope: TraceScope) => T): T {
    const ctx: SpanContext = { id: this.nextId++, name, parent };
    const start = this.now();
    const scope: TraceScope = {
      spanId: ctx.id,
      trace: <U>(childName: string, childFn: (s: TraceScope) => U): U =>
        this.runSpan(childName, ctx, childFn),
    };

    const previous = activeContext;
    activeContext = ctx;
    let result: T;
    try {
      result = fn(scope);
    } catch (err) {
      this.record(ctx, start, false, true);
      throw err;
    } finally {
      activeContext = previous;
    }

    if (isThenable(result)) {
      const settle = (error: boolean) => this.record(ctx, start, true, error);
      // Use the original then (if patched) so bookkeeping is not itself traced.
      const then = (this.originalThen ?? Promise.prototype.then) as AnyFn;
      then.call(
        Promise.resolve(result),
        () => settle(false),
        () => settle(true),
      );
      return result;
    }

    this.record(ctx, start, false, false);
    return result;
  }

  private record(ctx: SpanContext, start: number, async: boolean, error: boolean): void {
    if (this.spans.length >= this.maxSpans) {
      this.dropped++;
      return;
    }
    this.spans.push({
      id: ctx.id,
      parentId: ctx.parent ? ctx.parent.id : null,
      name: ctx.name,
      start,
      end: this.now(),
      async,
      error,
    });
  }
}

export function createBrowserTracer(options?: BrowserTracerOptions): BrowserTracer {
  const tracer = new BrowserTracer(options);
  tracer.install();
  return tracer;
}
