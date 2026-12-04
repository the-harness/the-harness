```ts
interface FileBreakpoint {
  readonly id: string;
  readonly path: string;
  readonly line: number; // One-based source line.
  readonly column: number; // One-based source column.
  readonly enabled: boolean;
  readonly condition?: string;
  readonly hitCondition?: string;
  readonly logMessage?: string;
}

class UiBreakpointsService {
  readonly breakpoints: ComputedRef<readonly FileBreakpoint[]>;
  setSupportedLanguages(languages: readonly string[]): void; // Controls gutter click eligibility.
  upsert(values: readonly FileBreakpoint[]): void;
  remove(ids: readonly string[]): void;
  toggle(path: string, line: number): void; // Toggles all source breakpoints on a line.
}
```
