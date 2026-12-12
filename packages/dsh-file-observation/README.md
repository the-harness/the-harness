```ts
class DshFileObservationService {
  readonly onFileTouched: HookSlot<(event: FileTouchEvent) => void>;
  recordRead(filePath: string, mtimeMs: number): void;
  recordWrite(filePath: string, mtimeMs: number): void;
  assertSafeToOverwrite(filePath: string, currentMtimeMs: number | undefined): void; // throws if unread or modified externally
}

const useReadFileTool: () => void; // registers read tool
const useWriteFileTool: () => void; // registers write tool
const useEditFileTool: () => void; // registers edit tool
const useReadImageTool: () => void; // registers read_image tool
```
