# Async-aware tracing

This document explains how flamestack reconstructs *logical* call stacks from
asynchronous code, why it needs two different strategies for Node.js and the
browser, and what trade-offs each one makes.

## The problem

A sampling profiler such as the one built into V8 records the *physical* stack
at a given instant. Once an `await` suspends a function, its frame disappears
from the physical stack and the continuation later runs on top of the event
loop with no trace of who started it:

```ts
async function loadUser(id: string) {
  const row = await db.query(id); // loadUser is gone from the stack here
  return hydrate(row);             // ...and hydrate appears to have no parent
}
```

In a `.cpuprofile` this shows up as many short, shallow stacks rooted at
`(program)` or a microtask runner. flamestack instead records spans that carry
an explicit parent pointer, so `hydrate` is attributed to `loadUser` even
though they never share a physical stack.

## Spans

Every traced call produces a span (see `src/tracer/types.ts`):

| Field      | Meaning                                                  |
|------------|----------------------------------------------------------|
| `id`       | Monotonically increasing integer, unique per tracer      |
| `parentId` | Id of the logical parent span, or `null` for roots       |
| `name`     | Label shown in the graph                                 |
| `start`    | High-resolution timestamp (ms) when the span began       |
| `end`      | Timestamp when the returned promise settled              |
| `meta`     | Optional user data (file, line, tags)                    |

The shared bookkeeping lives in `BaseTracer`. Subclasses only have to answer
one question: *what is the current span right now?* That is the job of the
context propagation strategy.

## Node.js: `AsyncLocalStorage`

`NodeTracer` stores the active span in an `AsyncLocalStorage` instance from
`node:async_hooks`. When `trace(name, fn)` is called it:

1. reads the current span from the store (this becomes `parentId`),
2. opens a new span,
3. runs `fn` inside `storage.run(newSpan, fn)`,
4. closes the span when the result settles, whether it resolves or rejects.

Because Node propagates the store through every async resource (promises,
timers, I/O callbacks, `EventEmitter` listeners bound via `AsyncResource`),
children are attributed correctly even across `setTimeout`, streams, and
third-party libraries that never heard of flamestack.

Overhead is dominated by `AsyncLocalStorage` itself. On Node 20+ this is a few
hundred nanoseconds per span and is usually negligible unless you trace very
hot, tiny functions.

## Browser: promise wrapping

Browsers do not (yet) expose an equivalent of `AsyncLocalStorage`, so
`BrowserTracer` uses a cooperative approach:

- A module-level variable holds the *current* span.
- `trace(name, fn)` sets it before calling `fn` and restores the previous value
  synchronously afterwards.
- The promise returned by `fn` is wrapped so that callbacks attached through
  the tracer re-enter the correct span before running.

The consequence is that context survives `await` **only inside traced
functions**. If you call into untraced code that schedules its own work (for
example a raw `setTimeout` or a `fetch().then(...)` chain built outside
`trace`), spans created in those callbacks will be attached to whatever span
happens to be current at that moment - typically the root.

Guidelines for accurate browser traces:

- Wrap each logical unit of work in `tracer.trace(...)`, not just the entry
  point.
- Prefer `await` inside traced functions over detached `.then` chains.
- Use `tracer.bind(fn)` when handing a callback to an API that schedules it
  later (timers, event listeners, `requestAnimationFrame`).

```ts
import { createTracer } from 'flamestack';

const tracer = createTracer();

button.addEventListener(
  'click',
  tracer.bind(async () => {
    await tracer.trace('fetchResults', () => fetch('/api/search'));
    await tracer.trace('renderList', renderList);
  }),
);
```

## Concurrency and self time

Async spans can overlap: two children of the same parent may be in flight at
the same time. When `FrameTree` aggregates spans it computes:

- **total time** - wall-clock duration between `start` and `end`;
- **self time** - total time minus the *union* of child intervals, so
  concurrent children are not double-subtracted.

This means the sum of children widths in a flame graph can exceed their
parent's width when work runs concurrently. The renderer clamps children to
the parent bounds and scales them proportionally so the graph stays readable;
hover tooltips always report the unscaled values.

## Choosing a tracer

`createTracer()` picks `NodeTracer` when `AsyncLocalStorage` is available and
falls back to `BrowserTracer` otherwise. You can force one explicitly:

```ts
import { NodeTracer, BrowserTracer } from 'flamestack/tracer';

const serverTracer = new NodeTracer();
const clientTracer = new BrowserTracer();
```

Both implement the same `Tracer` interface, so the rest of the pipeline
(`FrameTree`, renderers, exporters) does not care which one produced the
trace.
