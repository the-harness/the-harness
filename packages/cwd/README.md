```ts
class CwdService {
  readonly cwd: string;
  constructor(cwd?: string);
  resolve(filePath: string): string; // resolves a path relative to cwd (supports ~ and @ prefixes)
}
```
