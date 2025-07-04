/**
 * Shared types for the canvas renderer.
 *
 * The renderer works in a normalized "world" coordinate space where the
 * horizontal axis spans [0, 1] (the full duration of the root frame) and the
 * vertical axis is measured in rows (one row per stack depth). The viewport
 * maps that world space onto device pixels.
 */

/** Orientation of the graph: flame grows upward, icicle grows downward. */
export type RenderMode = 'flame' | 'icicle';

/** An axis-aligned rectangle in pixel space. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A frame that has been laid out in world space and is ready to be drawn.
 * `start` and `end` are normalized to [0, 1]; `depth` is the row index.
 */
export interface LayoutRect<TFrame = unknown> {
  id: string;
  label: string;
  start: number;
  end: number;
  depth: number;
  /** The source frame this rect was produced from. */
  frame: TFrame;
}

/** Visual parameters used when painting frames. */
export interface RendererTheme {
  background: string;
  text: string;
  textMuted: string;
  border: string;
  highlight: string;
  /** Font used for frame labels, in CSS shorthand. */
  font: string;
  /** Base hue range used by the default color scheme, in degrees. */
  hueRange: [number, number];
}

/** Options accepted when creating a renderer instance. */
export interface RendererOptions {
  mode?: RenderMode;
  /** Height of a single frame row in CSS pixels. */
  rowHeight?: number;
  /** Minimum width in CSS pixels for a frame to be drawn at all. */
  minFrameWidth?: number;
  /** Minimum width in CSS pixels before a label is rendered inside a frame. */
  minLabelWidth?: number;
  /** Smallest visible fraction of the root span allowed when zooming in. */
  minZoomSpan?: number;
  theme?: Partial<RendererTheme>;
  /** Override for devicePixelRatio, mostly useful in tests. */
  pixelRatio?: number;
}

/** Fully-resolved renderer options with defaults applied. */
export interface ResolvedRendererOptions {
  mode: RenderMode;
  rowHeight: number;
  minFrameWidth: number;
  minLabelWidth: number;
  minZoomSpan: number;
  theme: RendererTheme;
  pixelRatio: number;
}

/** Snapshot of the viewport, useful for syncing external UI such as minimaps. */
export interface ViewportState {
  /** Left edge of the visible window in world units [0, 1]. */
  start: number;
  /** Right edge of the visible window in world units [0, 1]. */
  end: number;
  /** Vertical scroll offset in CSS pixels. */
  scrollY: number;
  width: number;
  height: number;
}

export const DEFAULT_THEME: RendererTheme = {
  background: '#ffffff',
  text: '#1f2328',
  textMuted: '#6e7781',
  border: 'rgba(0, 0, 0, 0.12)',
  highlight: '#ff00aa',
  font: '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  hueRange: [0, 60],
};

export function resolveRendererOptions(
  options: RendererOptions = {},
): ResolvedRendererOptions {
  const pixelRatio =
    options.pixelRatio ??
    (typeof globalThis !== 'undefined' &&
    typeof (globalThis as { devicePixelRatio?: number }).devicePixelRatio === 'number'
      ? (globalThis as { devicePixelRatio: number }).devicePixelRatio
      : 1);

  return {
    mode: options.mode ?? 'flame',
    rowHeight: options.rowHeight ?? 18,
    minFrameWidth: options.minFrameWidth ?? 0.5,
    minLabelWidth: options.minLabelWidth ?? 24,
    minZoomSpan: options.minZoomSpan ?? 1e-6,
    theme: { ...DEFAULT_THEME, ...options.theme },
    pixelRatio,
  };
}
