/**
 * Import of Chrome DevTools / V8 `.cpuprofile` files.
 *
 * The format is a sampled call tree: `nodes` describes the tree, `samples`
 * lists the leaf node id observed at each tick and `timeDeltas[i]` is the
 * gap in microseconds between sample `i - 1` and sample `i` (with sample 0
 * measured from `startTime`).
 */

export interface CpuProfileCallFrame {
  functionName: string;
  scriptId: string | number;
  url: string;
  /** 0-based line number, -1 when unknown. */
  lineNumber: number;
  /** 0-based column number, -1 when unknown. */
  columnNumber: number;
}

export interface CpuProfileNode {
  id: number;
  callFrame: CpuProfileCallFrame;
  hitCount?: number;
  children?: number[];
  /** Present in profiles produced by newer V8 versions / Node --cpu-prof. */
  parent?: number;
}

export interface CpuProfile {
  nodes: CpuProfileNode[];
  startTime: number;
  endTime: number;
  samples?: number[];
  timeDeltas?: number[];
}

export interface ImportedFrame {
  name: string;
  file?: string;
  /** 1-based line number. */
  line?: number;
  /** 1-based column number. */
  col?: number;
}

export interface ImportedProfile {
  name: string;
  unit: 'microseconds';
  startValue: number;
  endValue: number;
  frames: ImportedFrame[];
  /** Each sample is a stack of frame indices, outermost first. */
  samples: number[][];
  /** Weight of each sample, aligned with `samples`. */
  weights: number[];
}

const ROOT_NAME = '(root)';

export function isCpuProfile(value: unknown): value is CpuProfile {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<CpuProfile>;
  return (
    Array.isArray(v.nodes) &&
    typeof v.startTime === 'number' &&
    typeof v.endTime === 'number'
  );
}

export function parseCpuProfile(input: string | unknown, name = 'profile'): ImportedProfile {
  const raw = typeof input === 'string' ? JSON.parse(input) : input;
  if (!isCpuProfile(raw)) {
    throw new Error('flamestack: input is not a valid .cpuprofile');
  }
  return importCpuProfile(raw, name);
}

export function importCpuProfile(profile: CpuProfile, name = 'profile'): ImportedProfile {
  const nodeById = new Map<number, CpuProfileNode>();
  for (const node of profile.nodes) nodeById.set(node.id, node);

  // Resolve parents from both the `parent` field and `children` arrays.
  // Previously only `children` was used and nodes were assumed to appear in
  // topological order, which is not guaranteed (Node's --cpu-prof output
  // frequently lists children before their parents).
  const parentOf = new Map<number, number>();
  for (const node of profile.nodes) {
    if (typeof node.parent === 'number') parentOf.set(node.id, node.parent);
    if (node.children) {
      for (const childId of node.children) parentOf.set(childId, node.id);
    }
  }

  const frames: ImportedFrame[] = [];
  const frameIndexByKey = new Map<string, number>();
  const frameIndexForNode = (node: CpuProfileNode): number => {
    const cf = node.callFrame;
    const fnName = cf.functionName || '(anonymous)';
    const key = `${fnName}\u0000${cf.url}\u0000${cf.lineNumber}\u0000${cf.columnNumber}`;
    let index = frameIndexByKey.get(key);
    if (index === undefined) {
      const frame: ImportedFrame = { name: fnName };
      if (cf.url) frame.file = cf.url;
      // V8 positions are 0-based; everything else in flamestack is 1-based.
      if (cf.lineNumber >= 0) frame.line = cf.lineNumber + 1;
      if (cf.columnNumber >= 0) frame.col = cf.columnNumber + 1;
      index = frames.length;
      frames.push(frame);
      frameIndexByKey.set(key, index);
    }
    return index;
  };

  const stackCache = new Map<number, number[]>();
  const stackForNode = (nodeId: number): number[] => {
    const cached = stackCache.get(nodeId);
    if (cached) return cached;
    const stack: number[] = [];
    const seen = new Set<number>();
    let current: number | undefined = nodeId;
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      const node = nodeById.get(current);
      if (!node) break;
      if (node.callFrame.functionName !== ROOT_NAME || parentOf.has(current)) {
        stack.push(frameIndexForNode(node));
      }
      current = parentOf.get(current);
    }
    stack.reverse();
    stackCache.set(nodeId, stack);
    return stack;
  };

  const samples: number[][] = [];
  const weights: number[] = [];

  if (profile.samples && profile.samples.length > 0 && profile.timeDeltas) {
    const count = Math.min(profile.samples.length, profile.timeDeltas.length);

    // Reconstruct absolute timestamps. Deltas can be negative when V8
    // records samples out of order, so sort before computing durations.
    const ticks: Array<{ nodeId: number; time: number }> = [];
    let time = profile.startTime;
    for (let i = 0; i < count; i++) {
      time += profile.timeDeltas[i];
      ticks.push({ nodeId: profile.samples[i], time });
    }
    ticks.sort((a, b) => a.time - b.time);

    // A sample's weight is the time until the *next* sample. The old code
    // used timeDeltas[i] directly, which is the gap *before* the sample and
    // shifted every duration onto the wrong stack.
    for (let i = 0; i < ticks.length; i++) {
      const end = i + 1 < ticks.length ? ticks[i + 1].time : profile.endTime;
      const weight = Math.max(0, end - ticks[i].time);
      if (weight === 0) continue;
      const stack = stackForNode(ticks[i].nodeId);
      if (stack.length === 0) continue;
      samples.push(stack);
      weights.push(weight);
    }
  } else {
    // No sample timeline: fall back to hit counts spread over the duration.
    const totalHits = profile.nodes.reduce((sum, n) => sum + (n.hitCount ?? 0), 0);
    const duration = Math.max(0, profile.endTime - profile.startTime);
    const interval = totalHits > 0 ? duration / totalHits : 0;
    for (const node of profile.nodes) {
      const hits = node.hitCount ?? 0;
      if (hits <= 0) continue;
      const stack = stackForNode(node.id);
      if (stack.length === 0) continue;
      samples.push(stack);
      weights.push(interval > 0 ? hits * interval : hits);
    }
  }

  return {
    name,
    unit: 'microseconds',
    startValue: profile.startTime,
    endValue: profile.endTime,
    frames,
    samples,
    weights,
  };
}
