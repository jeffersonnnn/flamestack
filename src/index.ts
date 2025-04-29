export type {
  Timestamp,
  FrameInfo,
  SpanRecord,
  Trace,
  FrameNode,
  GraphOrientation,
} from './core/types';

export {
  ROOT_KEY,
  frameKey,
  createRootNode,
  spanDuration,
  buildFrameTree,
  walkTree,
  treeDepth,
} from './core/frame-tree';

export const VERSION = '0.0.0';
