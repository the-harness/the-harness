import { useAskUserQuestionTool } from "./askUserQuestion.ts";
import { useBashTool } from "./bash.ts";
import { useEditTool } from "./edit.ts";
import { useFetchUrlTool } from "./fetchUrl.ts";
import { useGlobTool } from "./glob.ts";
import { useGrepTool } from "./grep.ts";
import { useReadTool } from "./read.ts";
import { useReadMediaFileTool } from "./readMediaFile.ts";
import { useKimiToolResults, type KimiToolResultOptions } from "./render.ts";
import { useSkillTool } from "./skill.ts";
import { useTaskTools } from "./task.ts";
import { useTodoListTool } from "./todoList.ts";
import { useWebSearchTool } from "./webSearch.ts";
import { useWriteTool } from "./write.ts";

export { askUserQuestionParameters, useAskUserQuestionTool } from "./askUserQuestion.ts";
export { bashParameters, useBashTool } from "./bash.ts";
export { editParameters, useEditTool } from "./edit.ts";
export { fetchUrlParameters, useFetchUrlTool } from "./fetchUrl.ts";
export { globParameters, useGlobTool } from "./glob.ts";
export { grepParameters, useGrepTool } from "./grep.ts";
export {
  isSensitiveFile,
  resolveToolPath,
  useToolPathResolver,
  type ToolPathOperation,
  type ToolPathResolver,
} from "./path.ts";
export { readParameters, useReadTool } from "./read.ts";
export { readMediaFileParameters, useReadMediaFileTool } from "./readMediaFile.ts";
export { useKimiToolResults, type KimiToolResultOptions } from "./render.ts";
export {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  renderToolResultForModel,
  type ToolResultRenderOptions,
} from "./result.ts";
export { skillParameters, useSkillTool } from "./skill.ts";
export {
  KimiTask,
  KimiTaskRegistry,
  generateTaskId,
  taskCompletionMessage,
  useTaskTools,
  type KimiTaskAgentInfo,
  type KimiTaskAgentRegistration,
  type KimiTaskInfo,
  type KimiTaskKind,
  type KimiTaskOutputSnapshot,
  type KimiTaskProcessInfo,
  type KimiTaskProcessRegistration,
  type KimiTaskRegistration,
  type KimiTaskStatus,
} from "./task.ts";
export { todoListParameters, useTodoListTool } from "./todoList.ts";
export { kimiTool, renderPrompt, toInputJsonSchema } from "./tool.ts";
export { useWebSearchTool, webSearchParameters } from "./webSearch.ts";
export { useWriteTool, writeParameters } from "./write.ts";

export interface KimiToolsOptions {
  readonly results?: KimiToolResultOptions;
}

export function useKimiTools(options: KimiToolsOptions = {}): void {
  useKimiToolResults(options.results);
  useReadTool();
  useWriteTool();
  useEditTool();
  useGrepTool();
  useGlobTool();
  useBashTool();
  useTaskTools();
  useReadMediaFileTool();
  useTodoListTool();
  useSkillTool();
  useWebSearchTool();
  useFetchUrlTool();
  useAskUserQuestionTool();
}
