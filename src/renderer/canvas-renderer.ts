import { dimColor, frameColor, toCss, type ColorScheme } from './color';

/**
 * Describes how to read name/value/children from an arbitrary tree node so the
 * renderer is not coupled to a specific frame tree implementation.
 */
export interface FrameAccessor<T> {
  getName(node: T): string;
  getValue(node: T): number;
  getChildren(node: T): readonly T[];
}

export interface BasicFrameNode {
  name: string;
  value: number;
  children: readonly BasicFrameNode[];
}

export const basicFrameAccessor: FrameAccessor<BasicFrameNode> = {
  getName: (node) => node.name,
  getValue: (node) => node.value,
  getChildren: (node) => node.children,
};

/** A frame positioned in normalized [0, 1] horizontal space. */
export interface LaidOutFrame<T> {
  node: T;
  name: string;
  depth: number;
  /** Normalized start offset relative to the root. */
  x: number;
  /** Normalized width relative to the root. */
  width: number;
}

/**
 * Flattens a tree into positioned frames. Children are laid out left-to-right
 * in their original order, each proportional to its value.
 */
export function computeFrameLayout<T>(root: T, accessor: FrameAccessor<T>): LaidOutFrame<T>[] {
  const total = accessor.getValue(root);
  if (!(total > 0)) return [];

  const result: LaidOutFrame<T>[] = [];
  const stack: Array<{ node: T; depth: number; x: number }> = [{ node: root, depth: 0, x: 0 }];

  while (stack.length > 0) {
    const { node, depth, x } = stack.pop()!;
    const width = accessor.getValue(node) / total;
    result.push({ node, name: accessor.getName(node), depth, x, width });

    const children = accessor.getChildren(node);
    let offset = x;
    const pending: Array<{ node: T; depth: number; x: number }> = [];
    for (const child of children) {
      const childValue = accessor.getValue(child);
      if (childValue <= 0) continue;
      pending.push({ node: child, depth: depth + 1, x: offset });
      offset += childValue / total;
    }
    for (let i = pending.length - 1; i >= 0; i--) stack.push(pending[i]);
  }

  return result;
}

export type GraphOrientation = 'flame' | 'icicle';

export interface CanvasRendererOptions {
  orientation?: GraphOrientation;
  frameHeight?: number;
  colorScheme?: ColorScheme;
  font?: string;
  /** Frames narrower than this many CSS pixels are skipped. */
  minFrameWidth?: number;
  textColor?: string;
  highlightColor?: string;
  backgroundColor?: string;
}

const DEFAULT_OPTIONS: Required<CanvasRendererOptions> = {
  orientation: 'flame',
  frameHeight: 18,
  colorScheme: 'warm',
  font: '11px ui-monospace, SFMono-Regular, Menlo, monospace',
  minFrameWidth: 0.5,
  textColor: '#1b1b1b',
  highlightColor: '#e040fb',
  backgroundColor: '#ffffff',
};

const TEXT_PADDING = 4;
const ELLIPSIS = '\u2026';

/**
 * Draws a flame or icicle graph onto a 2D canvas. The visible horizontal range
 * is controlled through a normalized window [start, end] so zoom and pan logic
 * can live in the viewport layer.
 */
export class CanvasFlameRenderer<T = BasicFrameNode> {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly accessor: FrameAccessor<T>;
  private options: Required<CanvasRendererOptions>;

  private frames: LaidOutFrame<T>[] = [];
  private maxDepth = 0;
  private windowStart = 0;
  private windowEnd = 1;
  private searchQuery = '';
  private cssWidth = 0;
  private cssHeight = 0;
  private readonly textWidthCache = new Map<string, number>();

  constructor(
    canvas: HTMLCanvasElement,
    accessor: FrameAccessor<T>,
    options: CanvasRendererOptions = {},
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('flamestack: unable to acquire 2D canvas context');
    this.canvas = canvas;
    this.ctx = ctx;
    this.accessor = accessor;
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.resize();
  }

  setData(root: T | null): void {
    this.frames = root ? computeFrameLayout(root, this.accessor) : [];
    this.maxDepth = this.frames.reduce((max, f) => Math.max(max, f.depth), 0);
  }

  setOptions(options: CanvasRendererOptions): void {
    if (options.font && options.font !== this.options.font) this.textWidthCache.clear();
    this.options = { ...this.options, ...options };
  }

  setWindow(start: number, end: number): void {
    const s = Math.max(0, Math.min(1, start));
    const e = Math.max(0, Math.min(1, end));
    if (e - s <= 0) return;
    this.windowStart = s;
    this.windowEnd = e;
  }

  setSearch(query: string): void {
    this.searchQuery = query.trim().toLowerCase();
  }

  /** Height in CSS pixels needed to show every depth level. */
  get contentHeight(): number {
    return this.frames.length === 0 ? 0 : (this.maxDepth + 1) * this.options.frameHeight;
  }

  /** Syncs the backing store with the element size and device pixel ratio. */
  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    this.cssWidth = rect.width || this.canvas.width;
    this.cssHeight = rect.height || this.canvas.height;
    this.canvas.width = Math.round(this.cssWidth * dpr);
    this.canvas.height = Math.round(this.cssHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  render(): void {
    const { ctx } = this;
    const { frameHeight, minFrameWidth, colorScheme, font, textColor, highlightColor, backgroundColor } =
      this.options;

    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);
    if (this.frames.length === 0) return;

    const span = this.windowEnd - this.windowStart;
    const scale = this.cssWidth / span;
    const searching = this.searchQuery.length > 0;

    ctx.font = font;
    ctx.textBaseline = 'middle';

    for (const frame of this.frames) {
      const px = (frame.x - this.windowStart) * scale;
      const pw = frame.width * scale;
      if (pw < minFrameWidth) continue;
      if (px + pw < 0 || px > this.cssWidth) continue;

      const py = this.frameY(frame.depth);
      if (py + frameHeight < 0 || py > this.cssHeight) continue;

      const matches = searching && frame.name.toLowerCase().includes(this.searchQuery);
      const base = frameColor(frame.name, colorScheme);
      ctx.fillStyle = matches ? highlightColor : toCss(searching ? dimColor(base) : base);

      const x0 = Math.max(px, 0);
      const x1 = Math.min(px + pw, this.cssWidth);
      const drawWidth = Math.max(x1 - x0 - (pw > 2 ? 1 : 0), 0.5);
      ctx.fillRect(x0, py, drawWidth, frameHeight - 1);

      const available = x1 - x0 - TEXT_PADDING * 2;
      if (available > 12) {
        const label = this.fitLabel(frame.name, available);
        if (label) {
          ctx.fillStyle = textColor;
          ctx.fillText(label, x0 + TEXT_PADDING, py + frameHeight / 2);
        }
      }
    }
  }

  /** Returns the frame under the given CSS pixel coordinate, if any. */
  hitTest(x: number, y: number): LaidOutFrame<T> | null {
    const { frameHeight } = this.options;
    const depth =
      this.options.orientation === 'icicle'
        ? Math.floor(y / frameHeight)
        : Math.floor((this.cssHeight - y) / frameHeight);
    if (depth < 0 || depth > this.maxDepth) return null;

    const span = this.windowEnd - this.windowStart;
    const normX = this.windowStart + (x / this.cssWidth) * span;

    for (const frame of this.frames) {
      if (frame.depth === depth && normX >= frame.x && normX < frame.x + frame.width) {
        return frame;
      }
    }
    return null;
  }

  private frameY(depth: number): number {
    const { frameHeight, orientation } = this.options;
    return orientation === 'icicle'
      ? depth * frameHeight
      : this.cssHeight - (depth + 1) * frameHeight;
  }

  private measure(text: string): number {
    let width = this.textWidthCache.get(text);
    if (width === undefined) {
      width = this.ctx.measureText(text).width;
      this.textWidthCache.set(text, width);
    }
    return width;
  }

  private fitLabel(text: string, maxWidth: number): string {
    if (this.measure(text) <= maxWidth) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (this.ctx.measureText(text.slice(0, mid) + ELLIPSIS).width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return lo > 0 ? text.slice(0, lo) + ELLIPSIS : '';
  }
}
