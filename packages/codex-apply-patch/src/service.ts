import { CwdService } from "@harness/cwd";
import { inject } from "@harness/di";
import type { FsService, OsFsPath } from "@harness/fs";
import { extractApplyPatchCommand, type ApplyPatchCommand } from "./exec.ts";
import { parsePatch } from "./parse.ts";
import {
  applyPatch,
  applyPatchWithFs,
  formatPatchSummary,
  verifyPatch,
  verifyPatchWithFs,
} from "./verify.ts";
import type { ApplyPatchFileChange, VerifiedFsPatch, VerifiedPatch } from "./types.ts";

export class CodexApplyPatchService {
  private readonly cwdService = inject(CwdService);

  verify(text: string, cwd: string = this.cwdService.cwd): VerifiedPatch {
    return verifyPatch(parsePatch(text), cwd);
  }

  apply(verified: VerifiedPatch): readonly ApplyPatchFileChange[] {
    return applyPatch(verified);
  }

  verifyFs(
    fs: FsService,
    text: string,
    cwd: OsFsPath,
    signal?: AbortSignal,
  ): Promise<VerifiedFsPatch> {
    return verifyPatchWithFs(fs, parsePatch(text), cwd, signal);
  }

  applyFs(
    fs: FsService,
    verified: VerifiedFsPatch,
    signal?: AbortSignal,
  ): Promise<readonly ApplyPatchFileChange[]> {
    return applyPatchWithFs(fs, verified, signal);
  }

  formatSummary(changes: readonly ApplyPatchFileChange[]): string {
    return formatPatchSummary(changes);
  }

  extractCommand(command: string, cwd: string = this.cwdService.cwd): ApplyPatchCommand | undefined {
    return extractApplyPatchCommand(command, cwd);
  }
}
