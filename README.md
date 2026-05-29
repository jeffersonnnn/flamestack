# flamestack

Render interactive **flame** and **icicle** graphs from async call traces captured in the browser or Node.js.

flamestack ships three loosely coupled layers. You can use them together or on their own:

| Layer      | Entry point            | Purpose                                                           |
| ---------- | ---------------------- | ----------------------------------------------------------------- |
| `tracer`   | `flamestack/tracer`    | Capture logical (async-aware) call stacks at runtime              |
| `core`     | `flamestack`           | Aggregate samples into a `FrameTree` with self/total timings       |
| `renderer` | `flamestack/renderer`  | Draw a `FrameTree` to a `<canvas>` with zoom, pan, and search     |
| `io`       | `flamestack/io`        | Export to speedscope JSON and import Chrome `.cpuprofile` files   |

> **Status:** pre-1.0. The public API may still change between minor versions.

## Installation

```sh
npm install flamestack
# or
pnpm add flamestack
```

flamestack has no runtime dependencies. The Node tracer requires Node.js 16.4+ (for a stable `AsyncLocalStorage`).

## Quick start

```ts
import { createTracer } from 'flamestack/tracer';
import { FrameTree } from 'flamestack';
import { CanvasRenderer } from 'flamestack/renderer';

const tracer = createTracer();

await tracer.trace('loadDashboard', async () => {
  await tracer.trace('fetchUser', () => fetch('/api/user'));
  await tracer.trace('fetchWidgets', () => fetch('/api/widgets'));
});

const trace = tracer.stop();
const tree = FrameTree.fromTrace(trace);

const canvas = document.querySelector('canvas')!;
const renderer = new CanvasRenderer(canvas, { mode: 'flame' });
renderer.setTree(tree);
```

## Tracing

`createTracer()` picks the right implementation for the current environment:

- **Node.js** uses `AsyncLocalStorage` so that parent/child relationships survive `await`, timers, and event emitters.
- **Browsers** use a lightweight Promise wrapper that propagates the active frame through `then` callbacks.

You can also import a specific implementation directly:

```ts
import { NodeTracer } from 'flamestack/tracer';

const tracer = new NodeTracer({ clock: () => performance.now() });
```

### Wrapping functions

```ts
// Trace a single call
const user = await tracer.trace('fetchUser', () => api.getUser(id));

// Wrap a function once and reuse it
const getUser = tracer.wrap('fetchUser', api.getUser.bind(api));
```

Concurrent work is attributed correctly: two `fetch` calls running in parallel under the same parent appear as siblings rather than being nested in whichever started first.

### Tracer options

| Option       | Type             | Default             | Description                                         |
| ------------ | ---------------- | ------------------- | --------------------------------------------------- |
| `clock`      | `() => number`   | `performance.now`   | High-resolution time source in milliseconds         |
| `maxDepth`   | `number`         | `256`               | Frames deeper than this are collapsed into a parent |
| `rootName`   | `string`         | `'(root)'`          | Name of the synthetic root frame                    |

## Rendering

`CanvasRenderer` draws a `FrameTree` onto a `<canvas>` element and handles device pixel ratio scaling automatically.

```ts
const renderer = new CanvasRenderer(canvas, {
  mode: 'icicle',      // 'flame' (root at bottom) or 'icicle' (root at top)
  rowHeight: 18,
  font: '12px ui-monospace, monospace',
});

renderer.setTree(tree);
renderer.search(/fetch/);   // highlight matching frames, dim the rest
renderer.zoomTo(frame);     // zoom so that `frame` fills the viewport
renderer.resetZoom();
```

### Interaction

When `interactive` is enabled (the default), the renderer attaches pointer and wheel handlers:

- **Scroll / pinch** — zoom around the cursor
- **Drag** — pan horizontally
- **Click** a frame — zoom to it
- **Double-click** empty space — reset zoom

Listen for frame events to build your own tooltips or side panels:

```ts
renderer.on('hover', (frame) => {
  tooltip.textContent = frame ? `${frame.name} — ${frame.total.toFixed(2)} ms` : '';
});

renderer.on('select', (frame) => console.log('selected', frame));
```

Call `renderer.destroy()` to remove listeners when unmounting.

### Colors

Frames are colored by a stable hash of their name so the same function keeps the same color across renders. Provide a custom palette via the `color` option:

```ts
new CanvasRenderer(canvas, {
  color: (frame) => (frame.name.startsWith('db.') ? '#d97706' : undefined),
});
```

Returning `undefined` falls back to the default hashed color.

## Import and export

```ts
import { toSpeedscope, fromCpuProfile } from 'flamestack/io';

// Export a trace for https://www.speedscope.app
const json = toSpeedscope(trace, { name: 'dashboard load' });
await fs.writeFile('trace.speedscope.json', JSON.stringify(json));

// Load a profile recorded in Chrome DevTools
const profile = JSON.parse(await fs.readFile('page.cpuprofile', 'utf8'));
const tree = FrameTree.fromTrace(fromCpuProfile(profile));
```

See [`docs/formats.md`](docs/formats.md) for details on how fields are mapped between formats.

## Roadmap

- Diff mode: overlay two traces and color frames by regression or improvement
- Framework-agnostic `<flame-stack>` embeddable component
- Optional React and Svelte wrappers

## Development

```sh
pnpm install
pnpm test        # vitest
pnpm lint        # eslint
pnpm build       # tsup -> dist/
```

## License

MIT
