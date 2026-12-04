```ts
class DshJobsService {
  start(options: { readonly command: string; readonly cwd: string; readonly run: (ctx: JobContext<void>) => Promise<void>; readonly kill?: () => void }): DshJobSnapshot;
  get(id: string): DshJobSnapshot | undefined;
  list(): readonly DshJobSnapshot[];
  readOutput(id: string, offset?: number): { readonly job: DshJobSnapshot; readonly chunk: string; readonly nextOffset: number } | undefined;
  kill(id: string): DshJobSnapshot | undefined;
}

function useJobTools(): void; // 注册 job_list、job_output、job_kill 工具
```
