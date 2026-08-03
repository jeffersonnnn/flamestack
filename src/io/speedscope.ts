import type { FrameInfo, FrameNode, FrameTree } from '../core/types';
import { FrameTable, frameKey } from './frame-table';

export const SPEEDSCOPE_SCHEMA = 'https://www.speedscope.app/file-format-schema.json';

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
  unit: 'milliseconds';
  startValue: number;
  endValue: number;
  events: SpeedscopeEvent[];
}

export interface SpeedscopeFile {
  $schema: string;
  name?: string;
  exporter?: string;
  activeProfileIndex?: number;
  shared: { frames: SpeedscopeFrame[] };
  profiles: SpeedscopeEventedProfile[];
}

function toSpeedscopeFrame(frame: FrameInfo): SpeedscopeFrame {
  const out: SpeedscopeFrame = { name: frame.name };
  if (frame.file !== undefined) out.file = frame.file;
  if (frame.line !== undefined) out.line = frame.line;
  if (frame.column !== undefined) out.col = frame.column;
  return out;
}

function fromSpeedscopeFrame(frame: SpeedscopeFrame): FrameInfo {
  return { name: frame.name, file: frame.file, line: frame.line, column: frame.col };
}

/**
 * Serializes a frame tree as a single evented speedscope profile.
 * Children are laid out sequentially from the parent's open time;
 * remaining self time follows the last child.
 */
export function exportSpeedscope(tree: FrameTree, name = 'flamestack'): SpeedscopeFile {
  const table = new FrameTable();
  const events: SpeedscopeEvent[] = [];

  const emit = (node: FrameNode, at: number): number => {
    const frame = table.intern(node.frame);
    events.push({ type: 'O', frame, at });
    let cursor = at;
    for (const child of node.children) {
      cursor = emit(child, cursor);
    }
    const end = Math.max(cursor, at + node.totalTime);
    events.push({ type: 'C', frame, at: end });
    return end;
  };

  let cursor = 0;
  for (const child of tree.root.children) {
    cursor = emit(child, cursor);
  }

  return {
    $schema: SPEEDSCOPE_SCHEMA,
    name,
    exporter: 'flamestack',
    activeProfileIndex: 0,
    shared: { frames: table.toArray().map(toSpeedscopeFrame) },
    profiles: [
      {
        type: 'evented',
        name,
        unit: 'milliseconds',
        startValue: 0,
        endValue: Math.max(cursor, tree.root.totalTime),
        events,
      },
    ],
  };
}

function createNode(id: number, frame: FrameInfo, parent: FrameNode | null): FrameNode {
  return { id, frame, selfTime: 0, totalTime: 0, children: [], parent };
}

/**
 * Rebuilds a frame tree from an evented speedscope profile. Sibling calls
 * with the same frame identity are merged into a single node.
 */
export function importSpeedscope(file: SpeedscopeFile, profileIndex = file.activeProfileIndex ?? 0): FrameTree {
  const profile = file.profiles[profileIndex];
  if (!profile || profile.type !== 'evented') {
    throw new Error(`Speedscope profile ${profileIndex} is missing or not evented`);
  }

  const table = FrameTable.from(file.shared.frames.map(fromSpeedscopeFrame));
  let nextId = 0;
  const root = createNode(nextId++, { name: profile.name || '(root)' }, null);
  const childIndex = new WeakMap<FrameNode, Map<string, FrameNode>>();

  const childFor = (parent: FrameNode, frame: FrameInfo): FrameNode => {
    let byKey = childIndex.get(parent);
    if (!byKey) {
      byKey = new Map();
      childIndex.set(parent, byKey);
    }
    const key = frameKey(frame);
    let child = byKey.get(key);
    if (!child) {
      child = createNode(nextId++, frame, parent);
      parent.children.push(child);
      byKey.set(key, child);
    }
    return child;
  };

  const stack: Array<{ node: FrameNode; frame: number; openedAt: number; childTime: number }> = [];
  let current = root;

  for (const event of profile.events) {
    if (event.type === 'O') {
      const node = childFor(current, table.get(event.frame));
      stack.push({ node, frame: event.frame, openedAt: event.at, childTime: 0 });
      current = node;
      continue;
    }

    const top = stack.pop();
    if (!top || top.frame !== event.frame) {
      throw new Error(`Unbalanced speedscope close event for frame ${event.frame} at ${event.at}`);
    }
    const duration = Math.max(0, event.at - top.openedAt);
    top.node.totalTime += duration;
    top.node.selfTime += Math.max(0, duration - top.childTime);
    const parentEntry = stack[stack.length - 1];
    if (parentEntry) parentEntry.childTime += duration;
    else root.totalTime += duration;
    current = parentEntry ? parentEntry.node : root;
  }

  if (stack.length > 0) {
    throw new Error(`Speedscope profile has ${stack.length} unclosed frame(s)`);
  }

  return {
    root,
    startTime: profile.startValue,
    endTime: profile.endValue,
  };
}
