```ts
const useBashTool: () => void; // registers Bash tool
const useKimiTaskNotifications: () => void; // subscribes to background task completion notifications
const useTaskListTool: () => void; // registers TaskList tool
const useTaskOutputTool: () => void; // registers TaskOutput tool
const useTaskStopTool: () => void; // registers TaskStop tool
const useWaitForTool: () => void; // registers WaitFor tool
const useReadTool: () => void; // registers Read tool
const useReadMediaFileTool: () => void; // registers ReadMediaFile tool
const useWriteTool: () => void; // registers Write tool
const useEditTool: () => void; // registers Edit tool
const useGlobTool: () => void; // registers Glob tool
const useGrepTool: () => void; // registers Grep tool
const useTodoListTool: () => void; // registers TodoList tool
const useAskUserQuestionTool: () => void; // registers AskUserQuestion tool
const useKimiSkillReminderHook: () => void; // registers Skill instruction injection hook
const useSkillTool: () => void; // registers Skill tool
const useFetchUrlTool: () => void; // registers FetchURL tool
const useWebSearchTool: () => void; // registers WebSearch tool

const useKimiToolResults: (options?: KimiToolResultOptions) => void; // installs Kimi Code tool result rendering (duration, error prefix, empty output, spill to file)
function kimiTool<TParameters extends ZodType>(options: {...}): ToolDefinition; // registers a tool using Kimi Code parameter schema rules
function createToolPathResolver(cwdService: CwdService): ToolPathResolver; // creates runtime path resolver with Kimi's out-of-bounds and credential path rejection
function createToolOsPathResolver(cwd: OsFsPath): ToolOsPathResolver; // creates OsFsPath resolver with Kimi's out-of-bounds and credential path rejection
function isSensitiveFile(path: string): boolean; // Kimi credential file check
```
