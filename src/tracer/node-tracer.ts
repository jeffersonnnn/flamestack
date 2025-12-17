import { AsyncLocalStorage } from 'node:async_hooks';
import { BaseTracer, type ContextStore } from './base-tracer';
import type { SpanRecord, TracerOptions } from './types';

/** ContextStore backed by Node's AsyncLocalStorage. */
class AsyncLocalContextStore implements ContextStore<SpanRecord> {
  private storage = new AsyncLocalStorage<SpanRecord>();

  get(): SpanRecord | undefined {
    return this.storage.getStore();
  }

  run<R>(value: SpanRecord, fn: () => R): R {
    return this.storage.run(value, fn);
  }

  dispose(): void {
    this.storage.disable();
  }
}

/**
 * Async-aware tracer for Node.js. Logical call stacks are reconstructed
 * across awaits, timers and I/O callbacks via AsyncLocalStorage.
 */
export class NodeTracer extends BaseTracer {
  protected readonly store: ContextStore<SpanRecord> = new AsyncLocalContextStore();

  constructor(options: TracerOptions = {}) {
    super(options);
  }
}

export function createNodeTracer(options?: TracerOptions): NodeTracer {
  return new NodeTracer(options);
}
