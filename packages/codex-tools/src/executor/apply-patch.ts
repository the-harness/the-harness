// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../../LICENSE.codex and ../../../NOTICE).

import {
  ApplyPatchError,
  type CodexApplyPatchService,
  type VerifiedPatch,
} from "@harness/codex-apply-patch";

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function executeApplyPatch(applyPatch: CodexApplyPatchService, patch: string) {
  let verified: VerifiedPatch;
  try {
    verified = applyPatch.verify(patch);
  } catch (error) {
    if (error instanceof ApplyPatchError) {
      throw new Error(`apply_patch verification failed: ${error.message}`);
    }
    throw error;
  }
  const start = performance.now();
  try {
    const summary = applyPatch.formatSummary(applyPatch.apply(verified));
    const wallTime = ((performance.now() - start) / 1000).toFixed(1);
    return `Exit code: 0\nWall time: ${wallTime} seconds\nOutput:\n${summary}`;
  } catch (error) {
    const wallTime = ((performance.now() - start) / 1000).toFixed(1);
    throw new Error(
      `Exit code: 1\nWall time: ${wallTime} seconds\nOutput:\n${formatError(error)}\n`,
    );
  }
}
