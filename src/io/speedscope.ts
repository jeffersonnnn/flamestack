/**
 * Export frame trees to the speedscope file format.
 *
 * Spec: https://www.speedscope.app/file-format-schema.json
 *
 * Each tree becomes one "evented" profile. Children are placed back to back
 * inside their parent's time span, which matches how flame graphs lay them out.
 */

export const SPEEDSCOPE_SCHEMA = 'https://www.speedscope.app/file-format-schema.json';

export type SpeedscopeUnit =
  | 'none'
  | 'nanoseconds'
  | 'microseconds'
  | 'milliseconds'
  | 'seconds'
  | 'bytes';

export interface SpeedscopeFrame {
  name: string;
  file?: string;
  line?: number;
  col?: number;
}

export interface SpeedscopeEvent {
  type: 'O' | 'C';
  frame: number;
  at: number;
}

export interface SpeedscopeEventedProfile {
  type: 'evented';
  name: string;
  unit: SpeedscopeUnit;
  startValue: number;
  endValue: number;
  events: SpeedscopeEvent[];
}

export interface SpeedscopeFile {
  $schema: typeof SPEEDSCOPE_SCHEMA;
  shared: { frames: SpeedscopeFrame[] };
  profiles: SpeedscopeEventedProfile[];
  name?: string;
  activeProfileIndex?: number;
  exporter?: string;
}

/**
 * Minimal structural shape required for export. Kept separate from the core
 * frame tree types so any tree with these fields can be exported.
 */
export interface ExportableNode {
  name: string;
  /** Inclusive value (self + children). */
  value: number;
  file?: string;
  line?: number;
  column?: number;
  children: readonly ExportableNode[];
}

export interface ExportProfileInput {
  name: string;
  root: ExportableNode;
  /**
   * When true the root node itself is emitted as a frame. Synthetic roots
   * (e.g. "(root)") are usually skipped.
   */
  includeRoot?: boolean;
}

export interface SpeedscopeExportOptions {
  name?: string;
  unit?: SpeedscopeUnit;
  exporter?: string;
  activeProfileIndex?: number;
}

class FrameTable {
  readonly frames: SpeedscopeFrame[] = [];
  private readonly index = new Map<string, number>();

  intern(node: ExportableNode): number {
    const key = `${node.name}\u0000${node.file ?? ''}\u0000${node.line ?? ''}\u0000${node.column ?? ''}`;
    const existing = this.index.get(key);
    if (existing !== undefined) return existing;

    const frame: SpeedscopeFrame = { name: node.name || '(anonymous)' };
    if (node.file) frame.file = node.file;
    if (node.line !== undefined) frame.line = node.line;
    if (node.column !== undefined) frame.col = node.column;

    const id = this.frames.length;
    this.frames.push(frame);
    this.index.set(key, id);
    return id;
  }
}

function durationOf(node: ExportableNode): number {
  let childSum = 0;
  for (const child of node.children) childSum += durationOf(child);
  const own = Number.isFinite(node.value) && node.value > 0 ? node.value : 0;
  return Math.max(own, childSum);
}

interface WorkItem {
  node: ExportableNode;
  start: number;
  phase: 'open' | 'close';
  frame: number;
  duration: number;
}

function buildEvents(
  roots: readonly ExportableNode[],
  table: FrameTable,
): { events: SpeedscopeEvent[]; end: number } {
  const events: SpeedscopeEvent[] = [];
  const durations = new Map<ExportableNode, number>();
  const duration = (n: ExportableNode): number => {
    let d = durations.get(n);
    if (d === undefined) {
      d = durationOf(n);
      durations.set(n, d);
    }
    return d;
  };

  const stack: WorkItem[] = [];
  let cursor = 0;
  const pushSiblings = (nodes: readonly ExportableNode[], start: number): void => {
    // Compute start offsets, then push in reverse so the first sibling pops first.
    const items: WorkItem[] = [];
    let t = start;
    for (const node of nodes) {
      const d = duration(node);
      if (d <= 0) continue;
      items.push({ node, start: t, phase: 'open', frame: table.intern(node), duration: d });
      t += d;
    }
    for (let i = items.length - 1; i >= 0; i--) stack.push(items[i]);
  };

  pushSiblings(roots, 0);
  for (const r of roots) cursor += duration(r);

  while (stack.length > 0) {
    const item = stack.pop()!;
    if (item.phase === 'close') {
      events.push({ type: 'C', frame: item.frame, at: item.start + item.duration });
      continue;
    }
    events.push({ type: 'O', frame: item.frame, at: item.start });
    stack.push({ ...item, phase: 'close' });
    pushSiblings(item.node.children, item.start);
  }

  return { events, end: cursor };
}

export function toSpeedscope(
  inputs: readonly ExportProfileInput[],
  options: SpeedscopeExportOptions = {},
): SpeedscopeFile {
  const table = new FrameTable();
  const unit = options.unit ?? 'milliseconds';

  const profiles: SpeedscopeEventedProfile[] = inputs.map((input) => {
    const roots = input.includeRoot ? [input.root] : input.root.children;
    const { events, end } = buildEvents(roots, table);
    return {
      type: 'evented',
      name: input.name,
      unit,
      startValue: 0,
      endValue: end,
      events,
    };
  });

  const file: SpeedscopeFile = {
    $schema: SPEEDSCOPE_SCHEMA,
    shared: { frames: table.frames },
    profiles,
    exporter: options.exporter ?? 'flamestack',
  };
  if (options.name) file.name = options.name;
  if (options.activeProfileIndex !== undefined) {
    file.activeProfileIndex = options.activeProfileIndex;
  }
  return file;
}

export function serializeSpeedscope(
  inputs: readonly ExportProfileInput[],
  options: SpeedscopeExportOptions = {},
  space?: number,
): string {
  return JSON.stringify(toSpeedscope(inputs, options), null, space);
}
