import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { ToolCallService } from "@harness/tool-call";
import { DshFileObservationService } from "./service.ts";
import { createEditTool, createReadImageTool, createReadTool, createWriteTool } from "./tools.ts";

export const useReadFileTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createReadTool(inject(CwdService), optionalInject(DshFileObservationService)),
  );
});

export const useWriteFileTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createWriteTool(inject(CwdService), optionalInject(DshFileObservationService)),
  );
});

export const useEditFileTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createEditTool(inject(CwdService), optionalInject(DshFileObservationService)),
  );
});

export const useReadImageTool = defineSetup(() => {
  inject(ToolCallService).useTool(createReadImageTool(inject(CwdService)));
});
