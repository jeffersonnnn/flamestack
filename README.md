# flamestack

Async-aware tracing and interactive flame/icicle graphs for TypeScript. Flamestack rebuilds logical call stacks across `await` boundaries so you can see where time goes in Promise-heavy code, in the browser or in Node.js.

## Installation

```bash
npm install flamestack
```

To work on the library itself:

```bash
git clone https://github.com/your-org/flamestack.git
cd flamestack
npm install
npm run build
```

## Usage

### Node.js (AsyncLocalStorage)

```ts
import { AsyncLocalStorage } from 'node:async_hooks';
import { Tracer, createNodeStore, buildFlameTree, toSpeedscope } from 'flamestack';

const tracer = new Tracer({ store: createNodeStore(new AsyncLocalStorage()) });

await tracer.trace('handleRequest', async () => {
  await tracer.trace('loadUser', () => db.users.find(id));
  await tracer.trace('renderPage', () => render());
});

const tree = buildFlameTree(tracer.getSpans());
const json = toSpeedscope(tree, 'request trace');
```

### Browser (Promise wrapper)

Browsers lack `AsyncLocalStorage`, so the default store tracks context synchronously. Use `tracer.bind()` to carry context into callbacks after an `await`:

```ts
const tracer = new Tracer();
await tracer.trace('fetchFeed', async () => {
  const data = await fetch('/feed').then(tracer.bind((r) => tracer.trace('parse', () => r.json())));
  return data;
});
```

### Diff two traces

```ts
import { diffFlameTrees } from 'flamestack';
const diff = diffFlameTrees(baselineTree, currentTree);
// diff.delta > 0 means a regression for that frame
```

The exported JSON opens directly in [speedscope](https://www.speedscope.app).

## Scripts

```bash
npm run build   # compile to dist/
npm run lint    # run ESLint
npm test        # run tests with Vitest
```

## Roadmap

- Canvas flame/icicle renderer with zoom, pan, and search highlighting
- Visual diff overlay coloring regressions and improvements
- Chrome DevTools `.cpuprofile` import
- Framework-agnostic component with React and Svelte wrappers

## License

MIT
