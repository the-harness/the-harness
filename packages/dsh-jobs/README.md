```ts
class DshJobsService {
  start(options: { readonly command: string; readonly cwd: string; readonly run: (ctx: JobContext<void>) => Promise<void>; readonly kill?: () => void }): DshJobSnapshot;
  get(id: string): DshJobSnapshot | undefined;
  list(): readonly DshJobSnapshot[];
  readOutput(id: string, offset?: number): { readonly job: DshJobSnapshot; readonly chunk: string; readonly nextOffset: number } | undefined;
  kill(id: string): DshJobSnapshot | undefined;
}

const useJobOutputTool: () => void; // registers job_output tool
const useJobListTool: () => void; // registers job_list tool
const useJobKillTool: () => void; // registers job_kill tool
```
