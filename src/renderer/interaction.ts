/**
 * Interaction controller for flame / icicle graph canvases.
 *
 * The controller is intentionally decoupled from the renderer. It only
 * talks to an {@link InteractionTarget}, so the same input handling can
 * drive the canvas renderer, a diff renderer, or a test double.
 *
 * Supported gestures:
 *  - wheel: zoom around the cursor (smoothly animated by default)
 *  - shift + wheel / horizontal wheel: pan horizontally
 *  - drag: pan in both axes
 *  - click: focus (zoom to) the frame under the cursor
 *  - double click: reset the viewport
 *  - keyboard: + / - zoom, arrows pan, 0 / Escape reset
 */

export interface InteractionTarget<T> {
  /** Multiply the horizontal zoom by `factor`, keeping canvas x `anchorX` fixed. */
  zoomAt(factor: number, anchorX: number): void;
  /** Move the content by the given CSS pixel delta (positive dx moves content right). */
  panBy(dx: number, dy: number): void;
  /** Return the node rendered at the given canvas-local CSS pixel position. */
  hitTest(x: number, y: number): T | null;
  /** Zoom the viewport so that `node` fills the visible width. */
  focus(node: T): void;
  /** Restore the initial viewport. */
  reset(): void;
  /** Schedule a redraw. Implementations are expected to coalesce calls. */
  requestRender(): void;
}

export interface InteractionOptions<T> {
  /** Zoom sensitivity per normalized wheel pixel. Default: 0.0015 */
  wheelZoomSpeed?: number;
  /** Distance in CSS pixels a pointer must travel before a press becomes a drag. Default: 4 */
  dragThreshold?: number;
  /** Animate wheel zoom instead of applying it immediately. Default: true */
  smoothZoom?: boolean;
  /** Time constant (ms) of the exponential zoom easing. Default: 60 */
  smoothZoomTau?: number;
  /** Enable keyboard shortcuts while the canvas has focus. Default: true */
  keyboard?: boolean;
  /** Pixels moved per arrow key press. Default: 40 */
  keyboardPanStep?: number;
  /** Zoom factor applied per +/- key press. Default: 1.25 */
  keyboardZoomFactor?: number;
  /** Called when the hovered node changes. */
  onHover?: (node: T | null, event: PointerEvent) => void;
  /** Called when a node is clicked (after it has been focused). */
  onSelect?: (node: T, event: PointerEvent) => void;
}

const LINE_HEIGHT_PX = 16;

/**
 * Convert a WheelEvent delta into CSS pixels regardless of `deltaMode`.
 */
export function normalizeWheelDelta(
  event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>,
  pageHeight: number,
): { dx: number; dy: number } {
  let scale = 1;
  if (event.deltaMode === 1) scale = LINE_HEIGHT_PX;
  else if (event.deltaMode === 2) scale = pageHeight;
  return { dx: event.deltaX * scale, dy: event.deltaY * scale };
}

interface PressState {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  dragging: boolean;
}

export class InteractionController<T> {
  private readonly canvas: HTMLCanvasElement;
  private readonly target: InteractionTarget<T>;
  private readonly opts: Required<Omit<InteractionOptions<T>, 'onHover' | 'onSelect'>> &
    Pick<InteractionOptions<T>, 'onHover' | 'onSelect'>;

  private press: PressState | null = null;
  private hovered: T | null = null;

  private pendingLogZoom = 0;
  private zoomAnchorX = 0;
  private rafId: number | null = null;
  private lastFrameTime = 0;

  private destroyed = false;

  constructor(canvas: HTMLCanvasElement, target: InteractionTarget<T>, options: InteractionOptions<T> = {}) {
    this.canvas = canvas;
    this.target = target;
    this.opts = {
      wheelZoomSpeed: options.wheelZoomSpeed ?? 0.0015,
      dragThreshold: options.dragThreshold ?? 4,
      smoothZoom: options.smoothZoom ?? true,
      smoothZoomTau: options.smoothZoomTau ?? 60,
      keyboard: options.keyboard ?? true,
      keyboardPanStep: options.keyboardPanStep ?? 40,
      keyboardZoomFactor: options.keyboardZoomFactor ?? 1.25,
      onHover: options.onHover,
      onSelect: options.onSelect,
    };

    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerCancel);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('dblclick', this.handleDoubleClick);

    if (this.opts.keyboard) {
      if (!canvas.hasAttribute('tabindex')) canvas.tabIndex = 0;
      canvas.addEventListener('keydown', this.handleKeyDown);
    }

    canvas.style.touchAction = 'none';
  }

  /** The node currently under the pointer, if any. */
  get hoveredNode(): T | null {
    return this.hovered;
  }

  /** Remove all listeners and cancel any running animation. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const c = this.canvas;
    c.removeEventListener('wheel', this.handleWheel);
    c.removeEventListener('pointerdown', this.handlePointerDown);
    c.removeEventListener('pointermove', this.handlePointerMove);
    c.removeEventListener('pointerup', this.handlePointerUp);
    c.removeEventListener('pointercancel', this.handlePointerCancel);
    c.removeEventListener('pointerleave', this.handlePointerLeave);
    c.removeEventListener('dblclick', this.handleDoubleClick);
    c.removeEventListener('keydown', this.handleKeyDown);
    this.stopAnimation();
    this.press = null;
    this.hovered = null;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private localPoint(event: MouseEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private setHovered(node: T | null, event: PointerEvent): void {
    if (node === this.hovered) return;
    this.hovered = node;
    this.canvas.style.cursor = node ? 'pointer' : 'default';
    this.opts.onHover?.(node, event);
    this.target.requestRender();
  }

  private zoomBy(logFactor: number, anchorX: number): void {
    if (!this.opts.smoothZoom) {
      this.target.zoomAt(Math.exp(logFactor), anchorX);
      this.target.requestRender();
      return;
    }
    this.pendingLogZoom += logFactor;
    this.zoomAnchorX = anchorX;
    if (this.rafId === null) {
      this.lastFrameTime = performance.now();
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private readonly tick = (now: number): void => {
    if (this.destroyed) return;
    const dt = Math.max(0, now - this.lastFrameTime);
    this.lastFrameTime = now;

    const fraction = 1 - Math.exp(-dt / this.opts.smoothZoomTau);
    let applied = this.pendingLogZoom * fraction;
    if (Math.abs(this.pendingLogZoom - applied) < 1e-4) {
      applied = this.pendingLogZoom;
    }
    this.pendingLogZoom -= applied;

    if (applied !== 0) {
      this.target.zoomAt(Math.exp(applied), this.zoomAnchorX);
      this.target.requestRender();
    }

    if (this.pendingLogZoom !== 0) {
      this.rafId = requestAnimationFrame(this.tick);
    } else {
      this.rafId = null;
    }
  };

  private stopAnimation(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.pendingLogZoom = 0;
  }

  // ---------------------------------------------------------------------------
  // Event handlers
  // ---------------------------------------------------------------------------

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const { x } = this.localPoint(event);
    const { dx, dy } = normalizeWheelDelta(event, this.canvas.clientHeight);

    const horizontalIntent = event.shiftKey || Math.abs(dx) > Math.abs(dy);
    if (horizontalIntent && !event.ctrlKey && !event.metaKey) {
      const delta = event.shiftKey && dx === 0 ? dy : dx;
      this.target.panBy(-delta, 0);
      this.target.requestRender();
      return;
    }

    // Trackpad pinch arrives as ctrl+wheel with small deltas; boost it.
    const speed = event.ctrlKey ? this.opts.wheelZoomSpeed * 6 : this.opts.wheelZoomSpeed;
    this.zoomBy(-dy * speed, x);
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || this.press) return;
    const { x, y } = this.localPoint(event);
    this.press = { pointerId: event.pointerId, startX: x, startY: y, lastX: x, lastY: y, dragging: false };
    this.canvas.setPointerCapture(event.pointerId);
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const { x, y } = this.localPoint(event);
    const press = this.press;

    if (!press || press.pointerId !== event.pointerId) {
      this.setHovered(this.target.hitTest(x, y), event);
      return;
    }

    if (!press.dragging) {
      const dist = Math.hypot(x - press.startX, y - press.startY);
      if (dist < this.opts.dragThreshold) return;
      press.dragging = true;
      this.canvas.style.cursor = 'grabbing';
      this.setHovered(null, event);
    }

    const dx = x - press.lastX;
    const dy = y - press.lastY;
    press.lastX = x;
    press.lastY = y;
    if (dx !== 0 || dy !== 0) {
      this.target.panBy(dx, dy);
      this.target.requestRender();
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const press = this.press;
    if (!press || press.pointerId !== event.pointerId) return;
    this.press = null;
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }

    const { x, y } = this.localPoint(event);
    if (press.dragging) {
      this.canvas.style.cursor = 'default';
      this.setHovered(this.target.hitTest(x, y), event);
      return;
    }

    const node = this.target.hitTest(x, y);
    if (node) {
      this.stopAnimation();
      this.target.focus(node);
      this.target.requestRender();
      this.opts.onSelect?.(node, event);
    }
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    if (this.press?.pointerId === event.pointerId) {
      this.press = null;
      this.canvas.style.cursor = 'default';
    }
  };

  private readonly handlePointerLeave = (event: PointerEvent): void => {
    if (!this.press) this.setHovered(null, event);
  };

  private readonly handleDoubleClick = (event: MouseEvent): void => {
    event.preventDefault();
    this.stopAnimation();
    this.target.reset();
    this.target.requestRender();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const centerX = this.canvas.clientWidth / 2;
    const step = this.opts.keyboardPanStep;
    const zoomLog = Math.log(this.opts.keyboardZoomFactor);

    switch (event.key) {
      case '+':
      case '=':
        this.zoomBy(zoomLog, centerX);
        break;
      case '-':
      case '_':
        this.zoomBy(-zoomLog, centerX);
        break;
      case '0':
      case 'Escape':
        this.stopAnimation();
        this.target.reset();
        this.target.requestRender();
        break;
      case 'ArrowLeft':
        this.target.panBy(step, 0);
        this.target.requestRender();
        break;
      case 'ArrowRight':
        this.target.panBy(-step, 0);
        this.target.requestRender();
        break;
      case 'ArrowUp':
        this.target.panBy(0, step);
        this.target.requestRender();
        break;
      case 'ArrowDown':
        this.target.panBy(0, -step);
        this.target.requestRender();
        break;
      default:
        return;
    }
    event.preventDefault();
  };
}
