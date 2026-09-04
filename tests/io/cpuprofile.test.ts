import { describe, expect, it } from 'vitest';
import { importCpuProfile, parseCpuProfile, type CpuProfile } from '../../src/io/cpuprofile';

const frame = (functionName: string, lineNumber = 0) => ({
  functionName,
  scriptId: '1',
  url: 'file:///app.js',
  lineNumber,
  columnNumber: 0,
});

function names(result: ReturnType<typeof importCpuProfile>, stack: number[]): string[] {
  return stack.map((i) => result.frames[i].name);
}

describe('importCpuProfile', () => {
  it('weights each sample by the time until the next sample', () => {
    const profile: CpuProfile = {
      nodes: [
        { id: 1, callFrame: frame('(root)'), children: [2, 3] },
        { id: 2, callFrame: frame('a', 4) },
        { id: 3, callFrame: frame('b', 9) },
      ],
      startTime: 0,
      endTime: 100,
      samples: [2, 3],
      timeDeltas: [10, 30],
    };
    const result = importCpuProfile(profile);
    expect(result.samples.map((s) => names(result, s))).toEqual([['a'], ['b']]);
    expect(result.weights).toEqual([30, 60]);
  });

  it('resolves parents when children are listed before parents', () => {
    const profile: CpuProfile = {
      nodes: [
        { id: 3, callFrame: frame('leaf'), parent: 2 },
        { id: 2, callFrame: frame('mid'), parent: 1 },
        { id: 1, callFrame: frame('(root)') },
      ],
      startTime: 0,
      endTime: 20,
      samples: [3],
      timeDeltas: [0],
    };
    const result = importCpuProfile(profile);
    expect(names(result, result.samples[0])).toEqual(['mid', 'leaf']);
  });

  it('handles out-of-order time deltas', () => {
    const profile: CpuProfile = {
      nodes: [
        { id: 1, callFrame: frame('(root)'), children: [2, 3] },
        { id: 2, callFrame: frame('a') },
        { id: 3, callFrame: frame('b') },
      ],
      startTime: 0,
      endTime: 50,
      samples: [2, 3],
      timeDeltas: [20, -10],
    };
    const result = importCpuProfile(profile);
    for (const w of result.weights) expect(w).toBeGreaterThanOrEqual(0);
    expect(result.weights.reduce((a, b) => a + b, 0)).toBe(40);
  });

  it('converts line numbers to 1-based', () => {
    const result = parseCpuProfile(
      JSON.stringify({
        nodes: [
          { id: 1, callFrame: frame('(root)', -1), children: [2] },
          { id: 2, callFrame: frame('fn', 0), hitCount: 1 },
        ],
        startTime: 0,
        endTime: 10,
      }),
    );
    expect(result.frames[0]).toMatchObject({ name: 'fn', line: 1, col: 1 });
    expect(result.weights).toEqual([10]);
  });

  it('rejects non-profile input', () => {
    expect(() => parseCpuProfile('{"foo":1}')).toThrow(/cpuprofile/);
  });
});
