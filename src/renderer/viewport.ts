import type { RenderMode, ViewportState } from './types';

export interface ViewportOptions {
  width: number;
  height: number;
  rowHeight: number;
  mode: RenderMode;
  minZoomSpan: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Maps the normalized world space of a laid-out trace onto canvas pixels and
 * owns all zoom / pan math. Contains no drawing logic so it can be unit tested
 * without a canvas.
 */
export class Viewport {
  private start = 0;
  private end = 1;
  private scrollY = 0;
  private width: number;
  private height: number;
  private totalRows = 0;

  readonly rowHeight: number;
  readonly mode: RenderMode;
  private readonly minZoomSpan: number;

  constructor(options: ViewportOptions) {
    this.width = Math.max(1, options.width);
    this.height = Math.max(1, options.height);
    this.rowHeight = options.rowHeight;
    this.mode = options.mode;
    this.minZoomSpan = options.minZoomSpan;
  }

  get span(): number {
    return this.end - this.start;
  }

  getState(): ViewportState {
    return {
      start: this.start,
      end: this.end,
      scrollY: this.scrollY,
      width: this.width,
      height: this.height,
    };
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.clampScroll();
  }

  /** Inform the viewport of the stack depth so vertical scrolling can be bounded. */
  setTotalRows(rows: number): void {
    this.totalRows = Math.max(0, rows);
    this.clampScroll();
  }

  /** Convert a world x coordinate in [0, 1] to a CSS pixel x. */
  toScreenX(worldX: number): number {
    return ((worldX - this.start) / this.span) * this.width;
  }

  /** Convert a CSS pixel x to a world x coordinate. */
  toWorldX(screenX: number): number {
    return this.start + (screenX / this.width) * this.span;
  }

  /** Top pixel of a given row, accounting for orientation and scroll. */
  rowToScreenY(depth: number): number {
    const offset = depth * this.rowHeight - this.scrollY;
    return this.mode === 'icicle'
      ? offset
      : this.height - offset - this.rowHeight;
  }

  /** Row index under a CSS pixel y, or -1 if outside the graph. */
  screenYToRow(screenY: number): number {
    const fromTop =
      this.mode === 'icicle'
        ? screenY + this.scrollY
        : this.height - screenY + this.scrollY;
    const row =
      this.mode === 'icicle'
        ? Math.floor(fromTop / this.rowHeight)
        : Math.ceil(fromTop / this.rowHeight) - 1;
    return row >= 0 && row < this.totalRows ? row : -1;
  }

  /** Whether a world-space interval intersects the visible window. */
  isVisible(start: number, end: number): boolean {
    return end > this.start && start < this.end;
  }

  /**
   * Zoom around a screen x anchor. A factor < 1 zooms in, > 1 zooms out.
   */
  zoomAt(screenX: number, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const anchor = this.toWorldX(clamp(screenX, 0, this.width));
    const nextSpan = clamp(this.span * factor, this.minZoomSpan, 1);
    const ratio = (anchor - this.start) / this.span;
    this.setRange(anchor - ratio * nextSpan, anchor - ratio * nextSpan + nextSpan);
  }

  /** Pan by a pixel delta. Positive dx moves the content left. */
  panBy(dx: number, dy = 0): void {
    const worldDx = (dx / this.width) * this.span;
    this.setRange(this.start + worldDx, this.end + worldDx);
    this.scrollY += this.mode === 'icicle' ? dy : -dy;
    this.clampScroll();
  }

  /** Fit the given world interval into the viewport. */
  focus(start: number, end: number): void {
    const span = Math.max(end - start, this.minZoomSpan);
    this.setRange(start, start + span);
  }

  reset(): void {
    this.start = 0;
    this.end = 1;
    this.scrollY = 0;
  }

  private setRange(start: number, end: number): void {
    const span = clamp(end - start, this.minZoomSpan, 1);
    const nextStart = clamp(start, 0, 1 - span);
    this.start = nextStart;
    this.end = nextStart + span;
  }

  private clampScroll(): void {
    const contentHeight = this.totalRows * this.rowHeight;
    const maxScroll = Math.max(0, contentHeight - this.height);
    this.scrollY = clamp(this.scrollY, 0, maxScroll);
  }
}
