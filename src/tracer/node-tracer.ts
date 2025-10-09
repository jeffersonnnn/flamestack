import { AsyncLocalStorage } from 'node:async_hooks';
import { BaseTracer } from './base-tracer';
import type { ContextStore, SpanId, TracerOptions } from './types';

/**
 * Context store backed by Node's AsyncLocalStorage. The active span id is
 * carried automatically through promises, timers and other async resources.
 */
class AsyncLocalContextStore implements ContextStore {
  private readonly als = new AsyncLocalStorage<SpanId>();

  current(): SpanId | null {
    return this.als.getStore() ?? null;
  }

  runWith<T>(spanId: SpanId, fn: () => T): T {
    return this.als.run(spanId, fn);
  }

  dispose(): void {
    this.als.disable();
  }
}

/**
 * Async-aware tracer for Node.js.
 *
 * @example
 * const tracer = new NodeTracer({ name: 'request' });
 * tracer.start();
 * await tracer.trace('handler', () => handle(req));
 * const trace = tracer.stop();
 */
export class NodeTracer extends BaseTracer {
  constructor(options: TracerOptions = {}) {
    super(options);
  }

  protected createContextStore(): ContextStore {
    return new AsyncLocalContextStore();
  }
}
