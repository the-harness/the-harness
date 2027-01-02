```ts
function toInputJsonSchema(parameters: ZodType): Record<string, unknown>;
function formatInvalidArgs(error: z.ZodError): string;
function dshTool<TParameters extends ZodType>(options: {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParameters;
  readonly execute: (args: z.infer<TParameters>, ctx: ToolExecutionContext) => Promise<string | readonly ContentBlock[]>;
}): ZodToolDefinition<TParameters>; // builds a DSH tool definition with automatic argument validation messages and oversized output spilling
```
