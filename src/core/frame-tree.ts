import type { FrameInfo, FrameNode, SpanRecord, Trace } from './types';

export const ROOT_KEY = '(root)';

/** Builds a stable identity string for a frame. */
export function frameKey(frame: FrameInfo): string {
  if (!frame.file) return frame.name;
  const loc = frame.line !== undefined ? `:${frame.line}${frame.column !== undefined ? `:${frame.column}` : ''}` : '';
  return `${frame.name} (${frame.file}${loc})`;
}

export function createRootNode(name: string = ROOT_KEY): FrameNode {
  return {
    key: ROOT_KEY,
    frame: { name },
    selfTime: 0,
    totalTime: 0,
    count: 0,
    depth: 0,
    parent: null,
    children: [],
  };
}

function getOrCreateChild(parent: FrameNode, frame: FrameInfo): FrameNode {
  const key = frameKey(frame);
  let child = parent.children.find((c) => c.key === key);
  if (!child) {
    child = {
      key,
      frame: { ...frame },
      selfTime: 0,
      totalTime: 0,
      count: 0,
      depth: parent.depth + 1,
      parent,
      children: [],
    };
    parent.children.push(child);
  }
  return child;
}

/** Duration of a span; pending spans are clamped to the trace end. */
export function spanDuration(span: SpanRecord, traceEnd: number): number {
  const end = span.end ?? traceEnd;
  return Math.max(0, end - span.start);
}

/**
 * Aggregates the flat span list of a trace into a merged call tree.
 *
 * Spans whose parent is missing from the trace are treated as top-level.
 * Async children may outlive their parent, so self time is clamped at zero.
 */
export function buildFrameTree(trace: Trace): FrameNode {
  const root = createRootNode(trace.name);
  const ids = new Set<number>(trace.spans.map((s) => s.id));
  const byParent = new Map<number | null, SpanRecord[]>();

  for (const span of trace.spans) {
    const parentKey = span.parentId !== null && ids.has(span.parentId) && span.parentId !== span.id ? span.parentId : null;
    let list = byParent.get(parentKey);
    if (!list) {
      list = [];
      byParent.set(parentKey, list);
    }
    list.push(span);
  }

  for (const list of byParent.values()) {
    list.sort((a, b) => a.start - b.start);
  }

  const visited = new Set<number>();

  const visit = (span: SpanRecord, parentNode: FrameNode): number => {
    if (visited.has(span.id)) return 0;
    visited.add(span.id);

    const duration = spanDuration(span, trace.endTime);
    const node = getOrCreateChild(parentNode, span.frame);
    node.totalTime += duration;
    node.count += 1;

    let childTime = 0;
    for (const child of byParent.get(span.id) ?? []) {
      childTime += visit(child, node);
    }
    node.selfTime += Math.max(0, duration - childTime);
    return duration;
  };

  for (const span of byParent.get(null) ?? []) {
    root.totalTime += visit(span, root);
  }
  root.count = 1;

  return root;
}

/** Depth-first pre-order traversal. Return `false` from the callback to skip a subtree. */
export function walkTree(node: FrameNode, fn: (node: FrameNode) => boolean | void): void {
  const stack: FrameNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (fn(current) === false) continue;
    for (let i = current.children.length - 1; i >= 0; i--) {
      stack.push(current.children[i]);
    }
  }
}

/** Maximum depth of the tree, useful for sizing the canvas. */
export function treeDepth(node: FrameNode): number {
  let max = node.depth;
  walkTree(node, (n) => {
    if (n.depth > max) max = n.depth;
  });
  return max - node.depth;
}
