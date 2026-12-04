```ts
function useKimiTools(options?: KimiToolsOptions): void; // 在当前 EffectScope 中注册全部 Kimi Code 内置工具，并安装结果渲染

interface KimiToolsOptions {
  readonly results?: KimiToolResultOptions; // 超长工具结果落盘目录
}

function useBashTool(): void; // 注册 Bash 工具
function useTaskTools(): void; // 注册 TaskList / TaskOutput / TaskStop / WaitFor 工具
function useReadTool(): void; // 注册 Read 工具
function useReadMediaFileTool(): void; // 注册 ReadMediaFile 工具
function useWriteTool(): void; // 注册 Write 工具
function useEditTool(): void; // 注册 Edit 工具
function useGlobTool(): void; // 注册 Glob 工具
function useGrepTool(): void; // 注册 Grep 工具
function useTodoListTool(): void; // 注册 TodoList 工具
function useAskUserQuestionTool(): void; // 注册 AskUserQuestion 工具
function useSkillTool(): void; // 注册 Skill 工具
function useFetchUrlTool(): void; // 注册 FetchURL 工具
function useWebSearchTool(): void; // 注册 WebSearch 工具

function useKimiToolResults(options?: KimiToolResultOptions): void; // 安装 Kimi Code 的工具结果渲染（耗时、错误前缀、空输出、超长落盘）
function kimiTool<TParameters extends ZodType>(options: {...}): ToolDefinition; // 以 Kimi Code 的参数 schema 规则注册工具
function useToolPathResolver(): ToolPathResolver; // 注册期捕获工作目录，得到执行期可用的路径解析函数；含 Kimi 的越界与凭据路径拒绝
function isSensitiveFile(path: string): boolean; // Kimi 的凭据文件判定
```
