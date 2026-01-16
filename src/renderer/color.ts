/**
 * Color utilities for the canvas renderer.
 *
 * Colors are derived deterministically from frame names so that the same
 * function keeps its color across zoom levels, re-renders and traces.
 */

export type ColorScheme = 'warm' | 'cool' | 'mono';

export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** FNV-1a 32-bit hash, stable across platforms. */
export function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Returns a stable color for a frame name in the given scheme. */
export function frameColor(name: string, scheme: ColorScheme = 'warm'): RGB {
  const hash = hashString(name);
  const a = (hash & 0xff) / 255;
  const b = ((hash >>> 8) & 0xff) / 255;
  const c = ((hash >>> 16) & 0xff) / 255;

  switch (scheme) {
    case 'cool':
      return {
        r: clampByte(50 + 60 * a),
        g: clampByte(120 + 90 * b),
        b: clampByte(170 + 70 * c),
      };
    case 'mono': {
      const v = clampByte(150 + 70 * a);
      return { r: v, g: v, b: v };
    }
    case 'warm':
    default:
      return {
        r: clampByte(205 + 50 * a),
        g: clampByte(90 + 120 * b),
        b: clampByte(40 + 40 * c),
      };
  }
}

/** Blends a color towards a neutral grey; used to dim non-matching frames. */
export function dimColor(color: RGB, amount = 0.7): RGB {
  const grey = 220;
  return {
    r: clampByte(color.r + (grey - color.r) * amount),
    g: clampByte(color.g + (grey - color.g) * amount),
    b: clampByte(color.b + (grey - color.b) * amount),
  };
}

export function toCss(color: RGB): string {
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
}
