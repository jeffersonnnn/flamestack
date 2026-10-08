import { describe, expect, it, vi } from 'vitest';
import { ELLIPSIS, LabelFitter, type TextMeasurer } from '../../src/renderer/text';

function createMeasurer(charWidth = 10): TextMeasurer & { calls: number } {
  const measurer = {
    font: '12px monospace',
    calls: 0,
    measureText(text: string) {
      measurer.calls++;
      return { width: text.length * charWidth };
    },
  };
  return measurer;
}

describe('LabelFitter', () => {
  it('returns the label unchanged when it fits', () => {
    const fitter = new LabelFitter(createMeasurer());
    expect(fitter.fit('render', 60)).toBe('render');
  });

  it('truncates with an ellipsis when the label is too wide', () => {
    const fitter = new LabelFitter(createMeasurer());
    // 5 slots: 4 characters + ellipsis
    expect(fitter.fit('renderFrame', 50)).toBe(`rend${ELLIPSIS}`);
  });

  it('trims trailing whitespace before the ellipsis', () => {
    const fitter = new LabelFitter(createMeasurer());
    expect(fitter.fit('foo bar baz', 50)).toBe(`foo${ELLIPSIS}`);
  });

  it('returns an empty string when fewer than minChars fit', () => {
    const fitter = new LabelFitter(createMeasurer());
    expect(fitter.fit('renderFrame', 20)).toBe('');
    expect(fitter.fit('renderFrame', 20, { minChars: 1 })).toBe(`r${ELLIPSIS}`);
  });

  it('handles empty input and non-positive widths', () => {
    const fitter = new LabelFitter(createMeasurer());
    expect(fitter.fit('', 100)).toBe('');
    expect(fitter.fit('render', 0)).toBe('');
    expect(fitter.fit('render', -5)).toBe('');
  });

  it('memoizes measurements', () => {
    const measurer = createMeasurer();
    const fitter = new LabelFitter(measurer);
    fitter.fit('renderFrame', 50);
    const callsAfterFirst = measurer.calls;
    fitter.fit('renderFrame', 50);
    expect(measurer.calls).toBe(callsAfterFirst);
  });

  it('invalidates the cache when the font changes', () => {
    const measurer = createMeasurer();
    const spy = vi.spyOn(measurer, 'measureText');
    const fitter = new LabelFitter(measurer);

    fitter.measure('render');
    measurer.font = '14px monospace';
    fitter.measure('render');

    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('bounds the cache size', () => {
    const fitter = new LabelFitter(createMeasurer(), 3);
    for (const label of ['a', 'b', 'c', 'd', 'e']) fitter.measure(label);
    expect(fitter.size).toBeLessThanOrEqual(3);
  });
});
