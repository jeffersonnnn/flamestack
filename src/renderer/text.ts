/**
 * Text measurement and label fitting utilities for the canvas renderer.
 *
 * Measuring text on a canvas is comparatively expensive, and flame graphs
 * redraw thousands of labels on every zoom or pan frame. The helpers in this
 * module cache widths per font and use a binary search to find the longest
 * prefix that fits, rather than trimming one character at a time.
 */

/** Minimal subset of CanvasRenderingContext2D needed for measurement. */
export interface MeasureContext {
  font: string;
  measureText(text: string): { width: number };
}

export interface TextMeasurerOptions {
  /** Maximum number of cached widths per font before old entries are evicted. */
  maxEntries?: number;
  /** Minimum number of visible characters (excluding the ellipsis) to render a label. */
  minChars?: number;
}

export const ELLIPSIS = '\u2026';

const DEFAULT_MAX_ENTRIES = 4096;
const DEFAULT_MIN_CHARS = 1;

export class TextMeasurer {
  private readonly ctx: MeasureContext;
  private readonly maxEntries: number;
  private readonly minChars: number;
  private readonly cache = new Map<string, Map<string, number>>();

  constructor(ctx: MeasureContext, options: TextMeasurerOptions = {}) {
    this.ctx = ctx;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.minChars = Math.max(0, options.minChars ?? DEFAULT_MIN_CHARS);
  }

  /** Returns the rendered width of `text` in the context's current font. */
  measure(text: string): number {
    const font = this.ctx.font;
    let widths = this.cache.get(font);
    if (!widths) {
      widths = new Map();
      this.cache.set(font, widths);
    }

    const cached = widths.get(text);
    if (cached !== undefined) {
      return cached;
    }

    const width = this.ctx.measureText(text).width;
    if (widths.size >= this.maxEntries) {
      // Map preserves insertion order, so the first key is the oldest entry.
      const oldest = widths.keys().next().value;
      if (oldest !== undefined) {
        widths.delete(oldest);
      }
    }
    widths.set(text, width);
    return width;
  }

  /**
   * Returns the longest prefix of `text` (followed by an ellipsis) that fits
   * within `maxWidth`. Returns the original text if it already fits, and an
   * empty string if not even `minChars` characters can be shown.
   */
  truncate(text: string, maxWidth: number): string {
    if (maxWidth <= 0 || text.length === 0) {
      return '';
    }
    if (this.measure(text) <= maxWidth) {
      return text;
    }
    if (this.measure(ELLIPSIS) > maxWidth) {
      return '';
    }

    // Operate on code points so surrogate pairs are never split.
    const chars = Array.from(text);
    let lo = 0;
    let hi = chars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const candidate = chars.slice(0, mid).join('') + ELLIPSIS;
      if (this.measure(candidate) <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    if (lo < this.minChars || lo === 0) {
      return '';
    }

    const prefix = chars.slice(0, lo).join('').replace(/\s+$/u, '');
    return prefix.length > 0 ? prefix + ELLIPSIS : '';
  }

  /** Drops all cached widths, e.g. after a device pixel ratio change. */
  clear(): void {
    this.cache.clear();
  }
}

const sharedMeasurers = new WeakMap<object, TextMeasurer>();

/** Returns a TextMeasurer shared by all callers using the same context. */
export function getTextMeasurer(ctx: MeasureContext): TextMeasurer {
  let measurer = sharedMeasurers.get(ctx);
  if (!measurer) {
    measurer = new TextMeasurer(ctx);
    sharedMeasurers.set(ctx, measurer);
  }
  return measurer;
}

/** Convenience wrapper that truncates using the shared measurer for `ctx`. */
export function truncateLabel(ctx: MeasureContext, text: string, maxWidth: number): string {
  return getTextMeasurer(ctx).truncate(text, maxWidth);
}
