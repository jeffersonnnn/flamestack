import { describe, expect, it, vi } from 'vitest';
import {
  ELLIPSIS,
  TextMeasurer,
  getTextMeasurer,
  truncateLabel,
  type MeasureContext,
} from '../../src/renderer/text';

function createContext(charWidth = 10): MeasureContext & { measureText: ReturnType<typeof vi.fn> } {
  return {
    font: '12px monospace',
    measureText: vi.fn((text: string) => ({ width: Array.from(text).length * charWidth })),
  };
}

describe('TextMeasurer.truncate', () => {
  it('returns the original text when it fits', () => {
    const measurer = new TextMeasurer(createContext());
    expect(measurer.truncate('abc', 30)).toBe('abc');
  });

  it('keeps the longest prefix that fits with an ellipsis', () => {
    const measurer = new TextMeasurer(createContext());
    expect(measurer.truncate('abcdef', 40)).toBe(`abc${ELLIPSIS}`);
  });

  it('returns an empty string when even the ellipsis does not fit', () => {
    const measurer = new TextMeasurer(createContext());
    expect(measurer.truncate('abcdef', 5)).toBe('');
    expect(measurer.truncate('abcdef', 0)).toBe('');
  });

  it('honours minChars', () => {
    const measurer = new TextMeasurer(createContext(), { minChars: 3 });
    expect(measurer.truncate('abcdef', 30)).toBe('');
    expect(measurer.truncate('abcdef', 40)).toBe(`abc${ELLIPSIS}`);
  });

  it('does not split surrogate pairs', () => {
    const measurer = new TextMeasurer(createContext());
    expect(measurer.truncate('\u{1F600}\u{1F600}\u{1F600}\u{1F600}', 30)).toBe(
      `\u{1F600}\u{1F600}${ELLIPSIS}`,
    );
  });

  it('trims trailing whitespace before the ellipsis', () => {
    const measurer = new TextMeasurer(createContext());
    expect(measurer.truncate('ab cdef', 40)).toBe(`ab${ELLIPSIS}`);
  });
});

describe('TextMeasurer.measure', () => {
  it('caches widths for the same font', () => {
    const ctx = createContext();
    const measurer = new TextMeasurer(ctx);
    expect(measurer.measure('abc')).toBe(30);
    expect(measurer.measure('abc')).toBe(30);
    expect(ctx.measureText).toHaveBeenCalledTimes(1);
  });

  it('re-measures when the font changes', () => {
    const ctx = createContext();
    const measurer = new TextMeasurer(ctx);
    measurer.measure('abc');
    ctx.font = 'bold 12px monospace';
    measurer.measure('abc');
    expect(ctx.measureText).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest entry when the cache is full', () => {
    const ctx = createContext();
    const measurer = new TextMeasurer(ctx, { maxEntries: 2 });
    measurer.measure('a');
    measurer.measure('b');
    measurer.measure('c');
    expect(ctx.measureText).toHaveBeenCalledTimes(3);
    measurer.measure('a');
    expect(ctx.measureText).toHaveBeenCalledTimes(4);
    measurer.measure('c');
    expect(ctx.measureText).toHaveBeenCalledTimes(4);
  });

  it('clear() drops cached widths', () => {
    const ctx = createContext();
    const measurer = new TextMeasurer(ctx);
    measurer.measure('abc');
    measurer.clear();
    measurer.measure('abc');
    expect(ctx.measureText).toHaveBeenCalledTimes(2);
  });
});

describe('truncateLabel', () => {
  it('shares a measurer per context', () => {
    const ctx = createContext();
    expect(getTextMeasurer(ctx)).toBe(getTextMeasurer(ctx));
    expect(truncateLabel(ctx, 'abcdef', 40)).toBe(`abc${ELLIPSIS}`);
    const calls = ctx.measureText.mock.calls.length;
    truncateLabel(ctx, 'abcdef', 40);
    expect(ctx.measureText.mock.calls.length).toBe(calls);
  });
});
