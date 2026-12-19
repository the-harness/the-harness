import { CodexApplyPatchService } from "@harness/codex-apply-patch";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { JobService } from "@harness/jobs";
import { ModelSelectionService } from "@harness/model-selection";
import type { ToolDefinition } from "@harness/tool-call";
import { TransportClient } from "@harness/transport";
import {
  createApplyPatchTool,
  createExecCommandTool,
  createWriteStdinTool,
  type ExecClient,
} from "./exec-tools.ts";
import { ExecSessionStore, type ExecSessionStoreOptions } from "./executor/exec.ts";
import { useRemoteWorkspace } from "./remote.ts";
import { createViewImageTool, supportsImageInput } from "./view-image.ts";

export interface WorkspaceClient extends ExecClient {
  applyPatch: Parameters<typeof createApplyPatchTool>[0];
  viewImage: Parameters<typeof createViewImageTool>[1];
}

export class CodexWorkspaceTools {
  private readonly model = inject(ModelSelectionService);
  readonly options: ExecSessionStoreOptions;
  readonly execCommand: ToolDefinition;
  readonly writeStdin: ToolDefinition;
  readonly applyPatch: ToolDefinition;
  readonly viewImage: ToolDefinition;

  constructor(options: ExecSessionStoreOptions = {}) {
    this.options = options;
    const client = optionalInject(TransportClient)
      ? useRemoteWorkspace(options)
      : useLocalWorkspace(options);
    this.execCommand = createExecCommandTool(client);
    this.writeStdin = createWriteStdinTool(client);
    this.applyPatch = createApplyPatchTool(client.applyPatch);
    this.viewImage = createViewImageTool(this.model, client.viewImage);
  }

  has(tool: ToolDefinition): boolean {
    return (
      tool === this.execCommand ||
      tool === this.writeStdin ||
      tool === this.applyPatch ||
      tool === this.viewImage
    );
  }

  canNest(tool: ToolDefinition): boolean {
    return this.has(tool) && (tool !== this.viewImage || supportsImageInput(this.model.model));
  }
}

function useLocalWorkspace(options: ExecSessionStoreOptions): WorkspaceClient {
  const cwd = inject(CwdService);
  const patch = inject(CodexApplyPatchService);
  const commands = new ExecSessionStore(inject(JobService), cwd, patch, options);
  return {
    execCommand: (args, ctx) => commands.execCommand(args, ctx),
    writeStdin: (args, ctx) => commands.writeStdin(args, ctx),
    async applyPatch(input, signal) {
      const { executeApplyPatch } = await import("./executor/apply-patch.ts");
      signal.throwIfAborted();
      return executeApplyPatch(patch, input.patch);
    },
    async viewImage(input, signal) {
      const { executeViewImage } = await import("./executor/view-image.ts");
      return executeViewImage(cwd, input.path, signal);
    },
  };
}
