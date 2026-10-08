/**
 * Label fitting helpers for the canvas renderer.
 *
 * Frame rectangles are often narrower than the function name they represent.
 * Clipping mid-glyph looks rough and hides that the name was shortened, so
 * labels are trimmed to whole characters and suffixed with an ellipsis.
 * Text measurement is one of the more expensive canvas calls, so widths are
 * memoized per font.
 */

export const ELLIPSIS = '\u2026';

/**
 * Minimal subset of CanvasRenderingContext2D needed for measuring text.
 * Accepting an interface keeps this module testable without a DOM.
 */
export interface TextMeasurer {
  font: string;
  measureText(text: string): { width: number };
}

export interface FitOptions {
  /**
   * Minimum number of visible characters (excluding the ellipsis) required
   * before a label is drawn at all. Below this an empty string is returned,
   * which avoids lone letters scattered across tiny frames.
   */
  minChars?: number;
}

const DEFAULT_MIN_CHARS = 2;
const DEFAULT_MAX_ENTRIES = 5000;

export class LabelFitter {
  private readonly widths = new Map<string, number>();
  private cachedFont = '';

  constructor(
    private readonly measurer: TextMeasurer,
    private readonly maxEntries: number = DEFAULT_MAX_ENTRIES,
  ) {}

  /** Returns the rendered width of `text` in the measurer's current font. */
  measure(text: string): number {
    this.syncFont();
    const cached = this.widths.get(text);
    if (cached !== undefined) return cached;

    const width = this.measurer.measureText(text).width;
    if (this.widths.size >= this.maxEntries) {
      // A full reset is cheaper than LRU bookkeeping and the cache
      // repopulates within a frame or two of rendering.
      this.widths.clear();
    }
    this.widths.set(text, width);
    return width;
  }

  /**
   * Returns `text` unchanged if it fits in `maxWidth`, otherwise the longest
   * prefix that fits once an ellipsis is appended. Returns an empty string
   * when not even `minChars` characters fit.
   */
  fit(text: string, maxWidth: number, options: FitOptions = {}): string {
    const minChars = Math.max(0, options.minChars ?? DEFAULT_MIN_CHARS);

    if (!text || maxWidth <= 0) return '';
    if (this.measure(text) <= maxWidth) return text;
    if (this.measure(ELLIPSIS) > maxWidth) return '';

    // Binary search for the largest prefix length whose truncated form fits.
    let lo = 0;
    let hi = text.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this.measure(this.truncated(text, mid)) <= maxWidth) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (best < minChars) return '';
    return this.truncated(text, best);
  }

  /** Drops all memoized widths, e.g. after a devicePixelRatio change. */
  clear(): void {
    this.widths.clear();
  }

  get size(): number {
    return this.widths.size;
  }

  private truncated(text: string, length: number): string {
    return text.slice(0, length).trimEnd() + ELLIPSIS;
  }

  private syncFont(): void {
    const font = this.measurer.font;
    if (font !== this.cachedFont) {
      this.widths.clear();
      this.cachedFont = font;
    }
  }
}
