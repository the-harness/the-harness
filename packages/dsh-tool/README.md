```ts
function toInputJsonSchema(parameters: ZodType): Record<string, unknown>;
function formatInvalidArgs(error: z.ZodError): string;
function dshTool<TParameters extends ZodType>(options: {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParameters;
  readonly execute: (args: z.infer<TParameters>, ctx: ToolExecutionContext) => Promise<string | readonly ContentBlock[]>;
}): ZodToolDefinition<TParameters>; // 构造自动做参数校验提示与超长输出落盘的 DSH 工具定义
```
