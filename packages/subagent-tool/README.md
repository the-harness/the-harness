```ts
const subagentParameters: z.ZodObject<{
  prompt: z.ZodString;
  name: z.ZodOptional<z.ZodString>;
  fork: z.ZodOptional<z.ZodBoolean>;
  presetPath: z.ZodOptional<z.ZodString>;
}>;

interface CreateSubagentToolOptions {
  readonly resolvePresetPath?: (raw: string) => FsPath;
}

function createSubagentTool(
  subagents: SubagentService,
  sessions: SessionManager,
  options?: CreateSubagentToolOptions,
): FunctionTool; // Build subagent tool: find or create child session by name (forking current context when fork is set, or loading a custom preset module when presetPath is set) and run one turn
```
