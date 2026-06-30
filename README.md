# flamestack

Interactive icicle and flame graphs from **async** call traces, captured in the
browser or Node.js.

Most profilers show you physical stacks, which fall apart as soon as an
`await` is involved. flamestack records logical call stacks so that work done
after an `await` is still attributed to the function that started it.

## Features

- Async-aware tracer using `AsyncLocalStorage` on Node and a promise wrapper in
  the browser
- Canvas-based flame and icicle renderer with smooth zoom, pan, and search
  highlighting
- Export to speedscope-compatible JSON
- Import of Chrome DevTools `.cpuprofile` files

## Installation

```sh
npm install flamestack
```

## Quick start

### 1. Capture a trace

```ts
import { createTracer } from 'flamestack';

const tracer = createTracer();

async function handleRequest(id: string) {
  return tracer.trace('handleRequest', async () => {
    const user = await tracer.trace('loadUser', () => db.users.find(id));
    return tracer.trace('renderPage', () => render(user));
  });
}

tracer.start();
await handleRequest('42');
const trace = tracer.stop();
```

### 2. Render it

```ts
import { FrameTree, CanvasRenderer, attachInteraction } from 'flamestack';

const tree = FrameTree.fromTrace(trace);
const canvas = document.querySelector('canvas')!;

const renderer = new CanvasRenderer(canvas, { mode: 'flame' });
renderer.setTree(tree);

// wheel to zoom, drag to pan, click a frame to focus it
attachInteraction(renderer);

renderer.search(/loadUser/);
```

Switch `mode` to `'icicle'` to draw roots at the top instead of the bottom.

### 3. Export or import

```ts
import { toSpeedscope, fromCpuProfile } from 'flamestack/io';

// open the result at https://www.speedscope.app
const json = JSON.stringify(toSpeedscope(trace, { name: 'request 42' }));

// load a profile saved from Chrome DevTools or `node --cpu-prof`
const imported = fromCpuProfile(await file.text());
renderer.setTree(FrameTree.fromTrace(imported));
```

## Documentation

- [Async tracing internals](docs/tracing.md) - how logical stacks are
  reconstructed and the limits of browser tracing
- [File formats](docs/formats.md) - details of speedscope export and
  `.cpuprofile` import

## Development

```sh
npm install
npm run build    # bundle with tsup
npm test         # run vitest
npm run lint
```

## License

MIT
