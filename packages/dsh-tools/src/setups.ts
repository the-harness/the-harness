import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { DshJobsService } from "@harness/dsh-jobs";
import { DshSpillService } from "@harness/dsh-spill";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import { SessionInteractionService } from "@harness/user-interaction";
import { WebSearchService } from "@harness/web-search";
import { createAskUserQuestionTool } from "./askUserQuestion.ts";
import { createBashTool } from "./bash.ts";
import { createGlobTool, createGrepTool } from "./fsSearch.ts";
import { createSkillTool } from "./skill.ts";
import { createWebFetchTool, createWebSearchTool } from "./web.ts";

export const useBashTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createBashTool(
      inject(CwdService),
      optionalInject(DshJobsService),
      optionalInject(DshSpillService),
    ),
  );
});

export const useGlobTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createGlobTool(inject(CwdService), optionalInject(DshSpillService)),
  );
});

export const useGrepTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createGrepTool(inject(CwdService), optionalInject(DshSpillService)),
  );
});

export const useWebSearchTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createWebSearchTool(inject(WebSearchService), inject(ModelSelectionService)),
  );
});

export const useWebFetchTool = defineSetup(() => {
  inject(ToolCallService).useTool(createWebFetchTool());
});

export const useSkillTool = defineSetup(() => {
  inject(ToolCallService).useTool(createSkillTool(inject(SkillsService)));
});

export const useAskUserQuestionTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createAskUserQuestionTool(optionalInject(SessionInteractionService)),
  );
});
