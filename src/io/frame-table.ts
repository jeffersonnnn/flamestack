import type { FrameInfo } from '../core/types';

/**
 * Stable identity key for a frame. Two frames with the same key are
 * considered the same logical function and are merged when building
 * trees or deduplicated when exporting shared frame tables.
 */
export function frameKey(frame: FrameInfo): string {
  const file = frame.file ?? '';
  const line = frame.line ?? -1;
  const column = frame.column ?? -1;
  return `${frame.name}\u0000${file}\u0000${line}\u0000${column}`;
}

/**
 * Copies a frame, dropping undefined location fields so serialized
 * output stays compact and comparisons stay predictable.
 */
export function normalizeFrame(frame: FrameInfo): FrameInfo {
  const out: FrameInfo = { name: frame.name || '(anonymous)' };
  if (frame.file !== undefined && frame.file !== '') out.file = frame.file;
  if (frame.line !== undefined && frame.line >= 0) out.line = frame.line;
  if (frame.column !== undefined && frame.column >= 0) out.column = frame.column;
  return out;
}

/**
 * Deduplicating table of frames. Used by exporters that reference frames
 * by index (speedscope) and by importers that need to merge siblings
 * sharing the same frame identity.
 */
export class FrameTable {
  private readonly index = new Map<string, number>();
  private readonly entries: FrameInfo[] = [];

  /** Returns the index of the frame, inserting it if necessary. */
  intern(frame: FrameInfo): number {
    const normalized = normalizeFrame(frame);
    const key = frameKey(normalized);
    const existing = this.index.get(key);
    if (existing !== undefined) return existing;
    const id = this.entries.length;
    this.entries.push(normalized);
    this.index.set(key, id);
    return id;
  }

  get(id: number): FrameInfo {
    const frame = this.entries[id];
    if (!frame) {
      throw new RangeError(`Unknown frame index ${id} (table size ${this.entries.length})`);
    }
    return frame;
  }

  has(frame: FrameInfo): boolean {
    return this.index.has(frameKey(normalizeFrame(frame)));
  }

  get size(): number {
    return this.entries.length;
  }

  toArray(): readonly FrameInfo[] {
    return this.entries;
  }

  static from(frames: readonly FrameInfo[]): FrameTable {
    const table = new FrameTable();
    for (const frame of frames) {
      // Preserve positional indices even when the source contains duplicates.
      const normalized = normalizeFrame(frame);
      const key = frameKey(normalized);
      table.entries.push(normalized);
      if (!table.index.has(key)) table.index.set(key, table.entries.length - 1);
    }
    return table;
  }
}
