import { AsyncLocalStorage } from 'node:async_hooks';
import { BaseTracer } from './base-tracer';
import type { ContextStore, Span, TracerOptions } from './types';

/**
 * ContextStore backed by Node's AsyncLocalStorage, which follows the logical
 * call chain through promises, timers and other async resources.
 */
export class AsyncLocalContextStore<T> implements ContextStore<T> {
  private readonly als = new AsyncLocalStorage<T>();

  get(): T | undefined {
    return this.als.getStore();
  }

  run<R>(value: T, fn: () => R): R {
    return this.als.run(value, fn);
  }
}

/**
 * Tracer for Node.js runtimes. Async boundaries are handled transparently
 * via AsyncLocalStorage, so no manual context passing is required.
 */
export class NodeTracer extends BaseTracer {
  constructor(options: TracerOptions = {}) {
    super(new AsyncLocalContextStore<Span>(), {
      now: options.now ?? (() => performance.now()),
      maxSpans: options.maxSpans,
    });
  }
}
