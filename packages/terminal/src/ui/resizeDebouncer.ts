export interface TerminalDimensions {
  cols: number;
  rows: number;
}

export const HORIZONTAL_RESIZE_DEBOUNCE_MS = 100;

export class TerminalResizeDebouncer {
  private rafId: number | undefined;
  private horizontalTimer: number | undefined;
  private flushRafId: number | undefined;
  private listeningPointerUp = false;
  private immediateNext = true;

  private readonly horizontalDebounceMs: number;

  constructor(
    private readonly getCurrentDimensions: () => TerminalDimensions | undefined,
    private readonly proposeDimensions: () => TerminalDimensions | undefined,
    private readonly applyResize: (cols: number, rows: number) => void,
    horizontalDebounceMs = HORIZONTAL_RESIZE_DEBOUNCE_MS,
  ) {
    this.horizontalDebounceMs = horizontalDebounceMs;
  }

  get hasPending(): boolean {
    return (
      this.rafId !== undefined ||
      this.horizontalTimer !== undefined ||
      this.flushRafId !== undefined
    );
  }

  schedule(immediate = false): void {
    if (immediate) this.immediateNext = true;
    if (this.rafId !== undefined) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = undefined;
      const runImmediate = this.immediateNext;
      this.immediateNext = false;
      this.evaluate(runImmediate);
    });
  }

  flush(): void {
    this.clearTimers();
    this.immediateNext = false;
    this.evaluate(true);
  }

  cancel(): void {
    this.clearTimers();
    this.immediateNext = false;
  }

  dispose(): void {
    this.cancel();
  }

  private readonly onPointerUp = (): void => {
    this.detachPointerUp();
    if (this.horizontalTimer === undefined) return;
    window.clearTimeout(this.horizontalTimer);
    this.horizontalTimer = undefined;
    // Wait one frame so sash pointerup handlers (e.g. snapping widths) commit to DOM first.
    if (this.flushRafId !== undefined) cancelAnimationFrame(this.flushRafId);
    this.flushRafId = requestAnimationFrame(() => {
      this.flushRafId = undefined;
      this.evaluate(true);
    });
  };

  private attachPointerUp(): void {
    if (this.listeningPointerUp) return;
    this.listeningPointerUp = true;
    window.addEventListener("pointerup", this.onPointerUp, { once: true, capture: true });
  }

  private detachPointerUp(): void {
    if (!this.listeningPointerUp) return;
    this.listeningPointerUp = false;
    window.removeEventListener("pointerup", this.onPointerUp, { capture: true });
  }

  private clearTimers(): void {
    if (this.rafId !== undefined) {
      cancelAnimationFrame(this.rafId);
      this.rafId = undefined;
    }
    if (this.horizontalTimer !== undefined) {
      window.clearTimeout(this.horizontalTimer);
      this.horizontalTimer = undefined;
    }
    if (this.flushRafId !== undefined) {
      cancelAnimationFrame(this.flushRafId);
      this.flushRafId = undefined;
    }
    this.detachPointerUp();
  }

  private evaluate(immediate: boolean): void {
    const current = this.getCurrentDimensions();
    const proposed = this.proposeDimensions();
    if (!current || !proposed) return;

    const colsChanged = proposed.cols !== current.cols;
    const rowsChanged = proposed.rows !== current.rows;
    if (!colsChanged && !rowsChanged) {
      if (this.horizontalTimer !== undefined) {
        window.clearTimeout(this.horizontalTimer);
        this.horizontalTimer = undefined;
      }
      this.detachPointerUp();
      return;
    }

    if (immediate || (!colsChanged && this.horizontalTimer === undefined)) {
      if (this.horizontalTimer !== undefined) {
        window.clearTimeout(this.horizontalTimer);
        this.horizontalTimer = undefined;
      }
      this.detachPointerUp();
      this.applyResize(proposed.cols, proposed.rows);
      return;
    }

    if (this.horizontalTimer !== undefined) window.clearTimeout(this.horizontalTimer);
    this.attachPointerUp();
    this.horizontalTimer = window.setTimeout(() => {
      this.horizontalTimer = undefined;
      this.detachPointerUp();
      const latest = this.proposeDimensions();
      const now = this.getCurrentDimensions();
      if (!latest || !now) return;
      if (latest.cols !== now.cols || latest.rows !== now.rows) {
        this.applyResize(latest.cols, latest.rows);
      }
    }, this.horizontalDebounceMs);
  }
}
