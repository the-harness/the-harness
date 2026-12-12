import { HookSlot } from "@harness/hooks";

export interface FileTouchEvent {
  readonly path: string;
  readonly operation: "read" | "write" | "edit";
}

export class DshFileObservationService {
  readonly hooks = {
    fileTouch: new HookSlot<FileTouchEvent, void>(),
  };

  private readonly observedMtime = new Map<string, number>();

  recordObserved(absPath: string, mtimeMs: number): void {
    this.observedMtime.set(absPath, mtimeMs);
  }

  hasObserved(absPath: string): boolean {
    return this.observedMtime.has(absPath);
  }

  isStale(absPath: string, currentMtimeMs: number): boolean {
    const prev = this.observedMtime.get(absPath);
    return prev !== undefined && Math.abs(prev - currentMtimeMs) > 1;
  }

  notifyTouch(event: FileTouchEvent): void {
    this.hooks.fileTouch.run(event, () => undefined);
  }
}
