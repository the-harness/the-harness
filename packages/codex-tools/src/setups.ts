import { CodexApplyPatchService } from "@harness/codex-apply-patch";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject } from "@harness/di";
import { JobService } from "@harness/jobs";
import { ModelSelectionService } from "@harness/model-selection";
import { ToolCallService } from "@harness/tool-call";
import { WebSearchService } from "@harness/web-search";
import {
  createApplyPatchTool,
  createExecCommandTool,
  createWriteStdinTool,
  getOrCreateExecSessionStore,
} from "./exec-tools.ts";
import type { CodexToolsOptions } from "./index.ts";
import { createUpdatePlanTool } from "./update-plan.ts";
import { createViewImageTool } from "./view-image.ts";
import { createWebSearchTool } from "./web-search.ts";

export const useExecCommandTool = defineSetup((options: CodexToolsOptions = {}) => {
  const store = getOrCreateExecSessionStore(
    inject(JobService),
    inject(CwdService),
    inject(CodexApplyPatchService),
    options,
  );
  inject(ToolCallService).useTool(createExecCommandTool(store));
});

export const useWriteStdinTool = defineSetup((options: CodexToolsOptions = {}) => {
  const store = getOrCreateExecSessionStore(
    inject(JobService),
    inject(CwdService),
    inject(CodexApplyPatchService),
    options,
  );
  inject(ToolCallService).useTool(createWriteStdinTool(store));
});

export const useViewImageTool = defineSetup((options: CodexToolsOptions = {}) => {
  if (options.viewImage === false) return;
  inject(ToolCallService).useTool(
    createViewImageTool(inject(CwdService), inject(ModelSelectionService)),
  );
});

export const useWebSearchTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createWebSearchTool(inject(WebSearchService), inject(ModelSelectionService)),
  );
});

export const useUpdatePlanTool = defineSetup(() => {
  inject(ToolCallService).useTool(createUpdatePlanTool());
});

export const useApplyPatchTool = defineSetup(() => {
  inject(ToolCallService).useTool(createApplyPatchTool(inject(CodexApplyPatchService)));
});
