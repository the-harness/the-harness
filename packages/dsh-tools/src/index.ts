import { useFsTools } from "@harness/dsh-file-observation";
import { useJobTools } from "@harness/dsh-jobs";
import { useTodoWriteTool } from "@harness/dsh-todo";
import { useAskUserQuestionTool } from "./askUserQuestion.ts";
import { useBashTool } from "./bash.ts";
import { useFsSearchTools } from "./fsSearch.ts";
import { useSkillTool } from "./skill.ts";
import { useWebTools } from "./web.ts";

export {
  DshFileObservationService,
  editParameters,
  readImageParameters,
  readParameters,
  useFsTools,
  writeParameters,
  type FileTouchEvent,
} from "@harness/dsh-file-observation";
export {
  DshJobsService,
  jobKillParameters,
  jobListParameters,
  jobOutputParameters,
  useJobTools,
  type DshJobSnapshot,
  type DshJobStatus,
} from "@harness/dsh-jobs";
export {
  DEFAULT_MAX_INLINE_TOKENS,
  DshSpillService,
  formatSpillNotice,
  type SpillRef,
} from "@harness/dsh-spill";
export {
  DshTodoService,
  todoWriteParameters,
  useTodoWriteTool,
  type DshTodoItem,
  type DshTodoStatus,
} from "@harness/dsh-todo";
export { dshTool, formatInvalidArgs, toInputJsonSchema } from "@harness/dsh-tool";

export { askUserQuestionParameters, useAskUserQuestionTool } from "./askUserQuestion.ts";
export { bashParameters, useBashTool } from "./bash.ts";
export { globParameters, grepParameters, useFsSearchTools } from "./fsSearch.ts";
export { loadSkillBody, renderSkillContent, skillParameters, useSkillTool } from "./skill.ts";
export {
  EXTERNAL_WEB_CONTENT_NOTICE,
  useWebTools,
  webFetchParameters,
  webSearchParameters,
} from "./web.ts";

export function useDshTools(): void {
  useBashTool();
  useJobTools();
  useFsTools();
  useFsSearchTools();
  useWebTools();
  useSkillTool();
  useTodoWriteTool();
  useAskUserQuestionTool();
}
