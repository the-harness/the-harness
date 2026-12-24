import { ApplyPatchError, CodexApplyPatchService, type VerifiedFsPatch } from "@harness/codex-apply-patch";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { ExecutorTarget } from "@harness/executor-manager";
import { FsService, OsFsPath, type FsExecutorId } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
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
import { createViewImageTool, readImageWithFs, supportsImageInput } from "./view-image.ts";

export interface WorkspaceClient extends ExecClient {
  applyPatch: Parameters<typeof createApplyPatchTool>[0];
  viewImage: Parameters<typeof createViewImageTool>[1];
}

export class CodexWorkspaceTools {
  private readonly model = inject(ModelSelectionService);
  readonly execCommand: ToolDefinition;
  readonly writeStdin: ToolDefinition;
  readonly applyPatch: ToolDefinition;
  readonly viewImage: ToolDefinition;

  constructor(readonly options: ExecSessionStoreOptions = {}) {
    const fs = inject(FsService);
    const patch = inject(CodexApplyPatchService);
    const harnessId = inject(HarnessIdentityService).id;
    const target = optionalInject(ExecutorTarget);
    const cwd = target ? target.cwd : optionalInject(CwdService)?.cwd ?? process.cwd();
    const cwdPath = OsFsPath.create({
      harnessId,
      ...(target && target.executorId !== "local"
        ? { executorId: target.executorId as FsExecutorId }
        : {}),
      path: cwd,
    });
    const client = optionalInject(TransportClient)
      ? useRemoteWorkspace(options)
      : useLocalWorkspace(options);
    this.execCommand = createExecCommandTool(client);
    this.writeStdin = createWriteStdinTool(client);
    this.applyPatch = createApplyPatchTool(async (input, signal) => {
      let verified: VerifiedFsPatch;
      try {
        verified = await patch.verifyFs(fs, input.patch, cwdPath, signal);
      } catch (error) {
        if (error instanceof ApplyPatchError) {
          throw new Error(`apply_patch verification failed: ${error.message}`);
        }
        throw error;
      }
      const start = performance.now();
      try {
        const summary = patch.formatSummary(await patch.applyFs(fs, verified, signal));
        const wallTime = ((performance.now() - start) / 1000).toFixed(1);
        return `Exit code: 0\nWall time: ${wallTime} seconds\nOutput:\n${summary}`;
      } catch (error) {
        const wallTime = ((performance.now() - start) / 1000).toFixed(1);
        throw new Error(
          `Exit code: 1\nWall time: ${wallTime} seconds\nOutput:\n${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    });
    this.viewImage = createViewImageTool(this.model, (input, signal) =>
      readImageWithFs(fs, cwdPath, input.path, signal),
    );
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
