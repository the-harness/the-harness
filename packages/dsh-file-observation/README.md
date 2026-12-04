```ts
class DshFileObservationService {
  readonly onFileTouched: HookSlot<(event: FileTouchEvent) => void>;
  recordRead(filePath: string, mtimeMs: number): void;
  recordWrite(filePath: string, mtimeMs: number): void;
  assertSafeToOverwrite(filePath: string, currentMtimeMs: number | undefined): void; // 未读取或外部修改时抛出错误
}

function useFsTools(): void; // 注册 read_file、read_image、write_file、edit_file 工具
```
