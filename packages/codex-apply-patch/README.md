```ts
interface ApplyPatchFileChange {
  readonly path: string; // path spelling in the patch; remains the source path on move
  readonly kind: "add" | "delete" | "update";
  readonly moveTo?: string; // destination path spelling in the patch
}

class ApplyPatchError extends Error {} // message is raw codex text without the "apply_patch verification failed: " prefix

interface ApplyPatchCommand {
  readonly patch: string; // patch body inside heredoc
  readonly cwd: string; // working directory after `cd <dir> &&`
}

interface VerifiedPatch {
  readonly cwd: string; // working directory used to resolve relative paths
  readonly changes: readonly VerifiedFileChange[]; // in patch order
}

class CodexApplyPatchService {
  verify(text: string, cwd?: string): VerifiedPatch; // parses and runs read-only dry run; throws ApplyPatchError on failure; cwd defaults to CwdService.cwd
  apply(verified: VerifiedPatch): readonly ApplyPatchFileChange[]; // writes changes in patch order without transactions or rollback; throws "No files were modified." on empty patch
  formatSummary(changes: readonly ApplyPatchFileChange[]): string; // "Success. Updated the following files:\nA ...\nM ...\nD ...\n"
  extractCommand(command: string, cwd?: string): ApplyPatchCommand | undefined; // extracts heredoc-form apply_patch; throws ApplyPatchError on bare patch commands
}
```
