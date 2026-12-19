import { onScopeDispose } from "reactivity";
import { CodexQuickJsCell } from "./cell.ts";
import type {
  CodexQuickJsCellResult,
  CodexQuickJsExecuteOptions,
  CodexQuickJsWaitOptions,
} from "./types.ts";

export class CodexQuickJsRuntimeService {
  private readonly cells = new Map<string, CodexQuickJsCell>();
  private readonly storedValues = new Map<string, unknown>();

  constructor() {
    onScopeDispose(() => {
      for (const cell of this.cells.values()) {
        cell.terminate("Scope disposed");
      }
      this.cells.clear();
      this.storedValues.clear();
    });
  }

  async execute(options: CodexQuickJsExecuteOptions): Promise<CodexQuickJsCellResult> {
    const cell = new CodexQuickJsCell(options, this.storedValues);
    this.cells.set(cell.cellId, cell);
    try {
      const result = await cell.start(options.yieldTimeMs);
      if (cell.isFinished) {
        this.cells.delete(cell.cellId);
      }
      return result;
    } catch (error) {
      this.cells.delete(cell.cellId);
      throw error;
    }
  }

  async wait(
    cellId: string,
    options: CodexQuickJsWaitOptions = {},
  ): Promise<CodexQuickJsCellResult> {
    const cell = this.cells.get(cellId);
    if (!cell) {
      return {
        cellId,
        status: "failed",
        outputs: [],
        error: `Unknown or finished cell '${cellId}'`,
      };
    }
    if (options.terminate) {
      const result = cell.terminate();
      this.cells.delete(cellId);
      return result;
    }
    const result = await cell.observe(options.yieldTimeMs, options.signal);
    if (cell.isFinished) {
      this.cells.delete(cellId);
    }
    return result;
  }

  listActiveCellIds(): readonly string[] {
    return [...this.cells.keys()];
  }
}
