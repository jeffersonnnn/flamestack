/**
 * Text layout helpers for the canvas renderer.
 *
 * Frame labels are drawn many times per animation frame while zooming and
 * panning, so measurement is cached and truncation uses a binary search
 * rather than trimming one character at a time.
 */

export type MeasureFn = (text: string) => number;

export interface MeasureContext {
  font: string;
  measureText(text: string): { width: number };
}

export const ELLIPSIS = '\u2026';

/** Labels shorter than this (in characters, excluding the ellipsis) are not worth drawing. */
export const MIN_VISIBLE_CHARS = 2;

const DEFAULT_CACHE_SIZE = 4096;

/**
 * Caches text widths per font. The cache is cleared automatically whenever
 * the context font changes, and is bounded to avoid unbounded growth when
 * rendering very large traces.
 */
export class TextMeasurer {
  private readonly cache = new Map<string, number>();
  private font = '';

  constructor(
    private readonly ctx: MeasureContext,
    private readonly maxEntries: number = DEFAULT_CACHE_SIZE,
  ) {}

  readonly measure: MeasureFn = (text: string): number => {
    if (text.length === 0) return 0;

    if (this.ctx.font !== this.font) {
      this.font = this.ctx.font;
      this.cache.clear();
    }

    const cached = this.cache.get(text);
    if (cached !== undefined) return cached;

    const width = this.ctx.measureText(text).width;
    if (this.cache.size >= this.maxEntries) {
      // Map preserves insertion order, so the first key is the oldest entry.
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(text, width);
    return width;
  };

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }
}

export function createMeasurer(ctx: MeasureContext, maxEntries?: number): TextMeasurer {
  return new TextMeasurer(ctx, maxEntries);
}

export interface TruncateOptions {
  /** Minimum number of characters to keep before giving up. */
  minChars?: number;
  /** Suffix appended to truncated labels. */
  ellipsis?: string;
}

/**
 * Fits `label` into `maxWidth` pixels, appending an ellipsis if it had to be
 * shortened. Returns an empty string when not even `minChars` characters
 * fit. Splits on code points so surrogate pairs are never broken.
 */
export function truncateLabel(
  label: string,
  maxWidth: number,
  measure: MeasureFn,
  options: TruncateOptions = {},
): string {
  const minChars = Math.max(1, options.minChars ?? MIN_VISIBLE_CHARS);
  const ellipsis = options.ellipsis ?? ELLIPSIS;

  if (!label || !(maxWidth > 0)) return '';
  if (measure(label) <= maxWidth) return label;

  const ellipsisWidth = measure(ellipsis);
  if (ellipsisWidth >= maxWidth) return '';

  const chars = Array.from(label);
  if (chars.length <= minChars) return '';

  const budget = maxWidth - ellipsisWidth;

  // Largest prefix length whose width fits in the budget.
  let lo = 0;
  let hi = chars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (measure(chars.slice(0, mid).join('')) <= budget) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  if (lo < minChars) return '';
  return chars.slice(0, lo).join('').trimEnd() + ellipsis;
}

/** @deprecated Use {@link truncateLabel}. Kept for backwards compatibility. */
export const fitLabel = truncateLabel;

/**
 * Produces a compact display name for a frame. File paths are reduced to
 * their basename so the function name stays visible in narrow frames.
 */
export function formatFrameLabel(name: string, file?: string, line?: number): string {
  const fn = name.trim() || '(anonymous)';
  if (!file) return fn;

  const base = file.split(/[\\/]/).filter(Boolean).pop() ?? file;
  return line !== undefined && line > 0 ? `${fn} ${base}:${line}` : `${fn} ${base}`;
}
