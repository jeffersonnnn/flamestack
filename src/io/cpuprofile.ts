/**
 * Importer for Chrome DevTools / V8 `.cpuprofile` files.
 *
 * A `.cpuprofile` is a sampled call tree. Each node has a call frame and a
 * list of child node ids. Self time is derived from the `samples` and
 * `timeDeltas` arrays when present, falling back to `hitCount` multiplied by
 * the average sampling interval otherwise.
 *
 * All times in the resulting tree are expressed in milliseconds.
 */

export interface CpuProfileCallFrame {
  functionName: string;
  scriptId: string | number;
  url: string;
  lineNumber: number;
  columnNumber: number;
}

export interface CpuProfileNode {
  id: number;
  callFrame: CpuProfileCallFrame;
  hitCount?: number;
  children?: number[];
  parent?: number;
}

export interface CpuProfile {
  nodes: CpuProfileNode[];
  startTime: number;
  endTime: number;
  samples?: number[];
  timeDeltas?: number[];
}

export interface ImportedFrameNode {
  name: string;
  file?: string;
  line?: number;
  column?: number;
  /** Time spent in this frame excluding children, in ms. */
  selfTime: number;
  /** Time spent in this frame including children, in ms. */
  totalTime: number;
  children: ImportedFrameNode[];
}

export interface ImportedProfile {
  name: string;
  /** Wall-clock start of the profile, in ms. */
  startTime: number;
  /** Wall-clock end of the profile, in ms. */
  endTime: number;
  root: ImportedFrameNode;
}

export interface CpuProfileImportOptions {
  /** Display name for the imported profile. */
  name?: string;
  /** Drop the synthetic `(idle)` node. Defaults to `true`. */
  dropIdle?: boolean;
  /** Drop the synthetic `(program)` node. Defaults to `false`. */
  dropProgram?: boolean;
}

const US_PER_MS = 1000;

export class CpuProfileParseError extends Error {
  constructor(message: string) {
    super(`Invalid .cpuprofile: ${message}`);
    this.name = 'CpuProfileParseError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Some tools wrap the profile (e.g. `{ profile: {...} }` from the inspector
 * protocol `Profiler.stop` response). Unwrap those shapes here.
 */
function unwrap(input: unknown): unknown {
  if (isRecord(input) && !Array.isArray(input.nodes) && isRecord(input.profile)) {
    return input.profile;
  }
  return input;
}

export function isCpuProfile(input: unknown): input is CpuProfile {
  const value = unwrap(input);
  return (
    isRecord(value) &&
    Array.isArray(value.nodes) &&
    typeof value.startTime === 'number' &&
    typeof value.endTime === 'number'
  );
}

function validate(input: unknown): CpuProfile {
  const value = unwrap(input);
  if (!isRecord(value)) throw new CpuProfileParseError('expected an object');
  if (!Array.isArray(value.nodes)) throw new CpuProfileParseError('missing `nodes` array');
  if (typeof value.startTime !== 'number' || typeof value.endTime !== 'number') {
    throw new CpuProfileParseError('missing `startTime` / `endTime`');
  }
  for (const node of value.nodes as unknown[]) {
    if (!isRecord(node) || typeof node.id !== 'number' || !isRecord(node.callFrame)) {
      throw new CpuProfileParseError('malformed node entry');
    }
  }
  const profile = value as unknown as CpuProfile;
  if (
    profile.samples &&
    profile.timeDeltas &&
    profile.samples.length !== profile.timeDeltas.length
  ) {
    throw new CpuProfileParseError('`samples` and `timeDeltas` length mismatch');
  }
  return profile;
}

/** Compute self time (in microseconds) per node id. */
function computeSelfTimes(profile: CpuProfile): Map<number, number> {
  const self = new Map<number, number>();
  const { samples, timeDeltas } = profile;

  if (samples && timeDeltas && samples.length > 0) {
    // timeDeltas[i] is the delta between sample i-1 and sample i. The duration
    // attributed to sample i is the gap until the next sample. The final
    // sample is attributed the remaining time until endTime, if positive.
    let timestamp = profile.startTime;
    const timestamps: number[] = new Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      timestamp += timeDeltas[i];
      timestamps[i] = timestamp;
    }
    for (let i = 0; i < samples.length; i++) {
      const next = i + 1 < samples.length ? timestamps[i + 1] : profile.endTime;
      const duration = Math.max(0, next - timestamps[i]);
      const id = samples[i];
      self.set(id, (self.get(id) ?? 0) + duration);
    }
    return self;
  }

  // Fallback: distribute total duration across hit counts.
  const totalHits = profile.nodes.reduce((sum, n) => sum + (n.hitCount ?? 0), 0);
  if (totalHits === 0) return self;
  const interval = (profile.endTime - profile.startTime) / totalHits;
  for (const node of profile.nodes) {
    if (node.hitCount) self.set(node.id, node.hitCount * interval);
  }
  return self;
}

/** Build a child map, honouring either `children` arrays or `parent` links. */
function buildChildMap(nodes: CpuProfileNode[]): Map<number, number[]> {
  const children = new Map<number, number[]>();
  const hasChildArrays = nodes.some((n) => Array.isArray(n.children));
  for (const node of nodes) {
    if (hasChildArrays) {
      children.set(node.id, node.children ? [...node.children] : []);
    } else if (!children.has(node.id)) {
      children.set(node.id, []);
    }
  }
  if (!hasChildArrays) {
    for (const node of nodes) {
      if (node.parent === undefined) continue;
      const list = children.get(node.parent);
      if (list) list.push(node.id);
      else children.set(node.parent, [node.id]);
    }
  }
  return children;
}

function findRootId(nodes: CpuProfileNode[], childMap: Map<number, number[]>): number {
  const referenced = new Set<number>();
  for (const list of childMap.values()) for (const id of list) referenced.add(id);
  const root = nodes.find((n) => !referenced.has(n.id));
  if (!root) throw new CpuProfileParseError('could not determine root node');
  return root.id;
}

function frameName(frame: CpuProfileCallFrame): string {
  if (frame.functionName) return frame.functionName;
  if (frame.url) return `(anonymous ${frame.url.split('/').pop() ?? frame.url})`;
  return '(anonymous)';
}

/**
 * Convert a parsed `.cpuprofile` object (or its JSON string) into a frame tree.
 */
export function importCpuProfile(
  input: unknown,
  options: CpuProfileImportOptions = {},
): ImportedProfile {
  const raw = typeof input === 'string' ? safeParse(input) : input;
  const profile = validate(raw);
  const dropIdle = options.dropIdle ?? true;
  const dropProgram = options.dropProgram ?? false;

  const byId = new Map<number, CpuProfileNode>();
  for (const node of profile.nodes) byId.set(node.id, node);

  const childMap = buildChildMap(profile.nodes);
  const selfTimes = computeSelfTimes(profile);
  const rootId = findRootId(profile.nodes, childMap);

  const shouldDrop = (node: CpuProfileNode): boolean => {
    const name = node.callFrame.functionName;
    return (dropIdle && name === '(idle)') || (dropProgram && name === '(program)');
  };

  // Iterative post-order traversal to avoid stack overflow on deep profiles.
  const built = new Map<number, ImportedFrameNode>();
  const stack: Array<{ id: number; visited: boolean }> = [{ id: rootId, visited: false }];
  const seen = new Set<number>();

  while (stack.length > 0) {
    const entry = stack.pop()!;
    const node = byId.get(entry.id);
    if (!node) continue;

    if (!entry.visited) {
      if (seen.has(entry.id)) continue; // guard against cycles
      seen.add(entry.id);
      stack.push({ id: entry.id, visited: true });
      for (const childId of childMap.get(entry.id) ?? []) {
        stack.push({ id: childId, visited: false });
      }
      continue;
    }

    const selfTime = (selfTimes.get(node.id) ?? 0) / US_PER_MS;
    const children: ImportedFrameNode[] = [];
    let childTotal = 0;
    for (const childId of childMap.get(node.id) ?? []) {
      const childNode = byId.get(childId);
      const child = built.get(childId);
      if (!childNode || !child || shouldDrop(childNode)) continue;
      if (child.totalTime <= 0) continue;
      children.push(child);
      childTotal += child.totalTime;
    }
    children.sort((a, b) => a.name.localeCompare(b.name));

    const { callFrame } = node;
    built.set(node.id, {
      name: frameName(callFrame),
      file: callFrame.url || undefined,
      // V8 line/column numbers are zero-based; expose one-based values.
      line: callFrame.lineNumber >= 0 ? callFrame.lineNumber + 1 : undefined,
      column: callFrame.columnNumber >= 0 ? callFrame.columnNumber + 1 : undefined,
      selfTime,
      totalTime: selfTime + childTotal,
      children,
    });
  }

  const root = built.get(rootId);
  if (!root) throw new CpuProfileParseError('failed to build call tree');

  return {
    name: options.name ?? 'cpuprofile',
    startTime: profile.startTime / US_PER_MS,
    endTime: profile.endTime / US_PER_MS,
    root: { ...root, name: '(root)', file: undefined, line: undefined, column: undefined },
  };
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new CpuProfileParseError(`JSON parse failed (${(err as Error).message})`);
  }
}
