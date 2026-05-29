# File formats

flamestack can exchange profiles with other tools. This document describes how data is mapped between flamestack's internal `Trace` model and external formats.

## Internal model

A `Trace` is a flat list of frame records:

```ts
interface TraceFrame {
  id: number;
  parentId: number | null;
  name: string;
  start: number; // ms, relative to trace start
  end: number;   // ms, relative to trace start
}
```

`FrameTree.fromTrace()` merges frames that share the same name *and* the same ancestor path, summing their durations. `total` is the merged wall time; `self` is `total` minus the total of all children.

## speedscope (export)

`toSpeedscope(trace, options)` produces a document matching the [speedscope file format schema](https://www.speedscope.app/file-format-schema.json).

- One **evented** profile is emitted per trace, using `O` (open) and `C` (close) events.
- Each distinct frame name becomes an entry in `shared.frames`.
- `unit` is always `"milliseconds"`.
- Because async frames may overlap in time, concurrently running siblings are serialized: a frame's close event is emitted before a later-starting sibling opens. Total time per frame is preserved, but the timeline view in speedscope may show sibling work as sequential.

| Option      | Description                                    |
| ----------- | ---------------------------------------------- |
| `name`      | Profile name shown in speedscope               |
| `exporter`  | Overrides the default `flamestack@<version>`   |

## Chrome `.cpuprofile` (import)

`fromCpuProfile(profile)` accepts the JSON produced by Chrome DevTools, `node --cpu-prof`, or the `Profiler.stop` CDP command.

Mapping rules:

- Each node's `callFrame` becomes a frame name formatted as `functionName (url:line:column)`. Anonymous functions are shown as `(anonymous)`.
- `samples` and `timeDeltas` are walked in order. Consecutive samples on the same stack are coalesced into a single frame span.
- `(program)`, `(idle)`, and `(garbage collector)` nodes are kept as top-level frames so their cost stays visible.
- Timestamps are converted from microseconds to milliseconds and rebased so the first sample starts at `0`.

### Limitations

- `.cpuprofile` files are sampled, so very short calls may not appear at all.
- Async causality is **not** reconstructed from CPU profiles; stacks reflect the synchronous JS stack at each sample.
- Line-level `positionTicks` data is ignored.
