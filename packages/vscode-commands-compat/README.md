```ts
class VscodeCommandsCompatService {
  registerCommand(command: string, callback: (...args: any[]) => unknown): Disposable;
  executeCommand<T = unknown>(command: string, ...rest: any[]): Promise<T | undefined>;
  getCommands(filterInternal?: boolean): Promise<string[]>;
}
```
