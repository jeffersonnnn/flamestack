import { describe, expect, it, vi } from 'vitest';
import {
  ELLIPSIS,
  TextMeasurer,
  fitLabel,
  formatFrameLabel,
  truncateLabel,
  type MeasureContext,
} from '../../src/renderer/text';

const CHAR_WIDTH = 10;
const measure = (text: string): number => Array.from(text).length * CHAR_WIDTH;

function fakeContext(): MeasureContext & { calls: number } {
  const ctx = {
    font: '12px sans-serif',
    calls: 0,
    measureText(text: string) {
      ctx.calls++;
      return { width: measure(text) };
    },
  };
  return ctx;
}

describe('truncateLabel', () => {
  it('returns the label unchanged when it fits', () => {
    expect(truncateLabel('render', 60, measure)).toBe('render');
  });

  it('truncates with an ellipsis to the widest fitting prefix', () => {
    const result = truncateLabel('processQueue', 60, measure);
    expect(result).toBe(`proce${ELLIPSIS}`);
    expect(measure(result)).toBeLessThanOrEqual(60);
  });

  it('returns an empty string when fewer than minChars fit', () => {
    expect(truncateLabel('processQueue', 25, measure)).toBe('');
    expect(truncateLabel('processQueue', 25, measure, { minChars: 1 })).toBe(`p${ELLIPSIS}`);
  });

  it('handles empty, zero, and NaN widths', () => {
    expect(truncateLabel('', 100, measure)).toBe('');
    expect(truncateLabel('abc', 0, measure)).toBe('');
    expect(truncateLabel('abc', Number.NaN, measure)).toBe('');
  });

  it('does not split surrogate pairs', () => {
    const result = truncateLabel('\u{1F525}\u{1F525}\u{1F525}\u{1F525}', 30, measure);
    expect(result).toBe(`\u{1F525}\u{1F525}${ELLIPSIS}`);
  });

  it('trims trailing whitespace before the ellipsis', () => {
    expect(truncateLabel('ab cdefgh', 40, measure)).toBe(`ab${ELLIPSIS}`);
  });

  it('keeps fitLabel as an alias', () => {
    expect(fitLabel).toBe(truncateLabel);
  });
});

describe('TextMeasurer', () => {
  it('caches measurements', () => {
    const ctx = fakeContext();
    const m = new TextMeasurer(ctx);
    m.measure('hello');
    m.measure('hello');
    expect(ctx.calls).toBe(1);
  });

  it('invalidates the cache when the font changes', () => {
    const ctx = fakeContext();
    const m = new TextMeasurer(ctx);
    m.measure('hello');
    ctx.font = 'bold 12px sans-serif';
    m.measure('hello');
    expect(ctx.calls).toBe(2);
  });

  it('evicts the oldest entry when full', () => {
    const ctx = fakeContext();
    const spy = vi.spyOn(ctx, 'measureText');
    const m = new TextMeasurer(ctx, 2);
    m.measure('a');
    m.measure('b');
    m.measure('c');
    expect(m.size).toBe(2);
    m.measure('a');
    expect(spy).toHaveBeenCalledTimes(4);
  });

  it('does not measure empty strings', () => {
    const ctx = fakeContext();
    expect(new TextMeasurer(ctx).measure('')).toBe(0);
    expect(ctx.calls).toBe(0);
  });
});

describe('formatFrameLabel', () => {
  it('uses the basename of the file', () => {
    expect(formatFrameLabel('load', '/app/src/loader.ts', 42)).toBe('load loader.ts:42');
    expect(formatFrameLabel('load', 'C:\\app\\loader.ts')).toBe('load loader.ts');
  });

  it('labels anonymous frames', () => {
    expect(formatFrameLabel('  ')).toBe('(anonymous)');
  });
});
