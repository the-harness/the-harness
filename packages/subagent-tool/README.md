```ts
const subagentParameters: z.ZodObject<{
  prompt: z.ZodString;
  name: z.ZodOptional<z.ZodString>;
  fork: z.ZodOptional<z.ZodBoolean>;
}>;

function createSubagentTool(subagents: SubagentService, sessions: SessionManager): FunctionTool; // Build subagent tool: find or create child session by name (forking current context when fork is set) and run one turn
```
