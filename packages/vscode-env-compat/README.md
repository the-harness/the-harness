```ts
class VscodeEnvCompatService {
  readonly appName = "Harness";
  readonly language: string;
  readonly clipboard: {
    readText(): Promise<string>;
    writeText(value: string): Promise<void>;
  };
  openExternal(target: Uri | string): Promise<boolean>;
}
```
