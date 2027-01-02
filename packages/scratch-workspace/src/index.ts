import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { inject, optionalInject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { SessionInstructionsService } from "@harness/session-instructions";
import { WorkspaceCatalog, type Workspace, type WorkspaceId } from "@harness/workspace-catalog";

export const SCRATCH_WORKSPACE_ID = "scratch" as WorkspaceId;
export const SCRATCH_WORKSPACE_DIR = join(homedir(), ".harness", "scratch");
export const SCRATCH_WORKSPACE_INSTRUCTIONS = [
  "This is a shared scratch workspace used across unrelated tasks and sessions.",
  "Files created or modified here may be shared with or left over from other conversations.",
  "Keep your work isolated (for example, create a task-specific subfolder or temporary path when writing files) and avoid relying on, modifying, or deleting existing files unless they are explicitly part of the current request.",
].join(" ");

export class ScratchWorkspaceService {
  private readonly catalog = inject(WorkspaceCatalog);
  private readonly instructions = optionalInject(SessionInstructionsService);
  private readonly identity = optionalInject(HarnessIdentityService);
  readonly dir = SCRATCH_WORKSPACE_DIR;

  ensure(): Workspace {
    mkdirSync(this.dir, { recursive: true });
    const existing = this.catalog.host.items.find((item) => item.id === SCRATCH_WORKSPACE_ID);
    if (existing) return existing;
    const harnessId = this.identity?.id ?? brand<HarnessId>("local");
    const scratch: Workspace = {
      id: SCRATCH_WORKSPACE_ID,
      name: "Scratch",
      executors: [{ folders: [OsFsPath.create({ harnessId, path: this.dir })] }],
    };
    this.catalog.host.items.push(scratch);
    this.instructions?.set(scratch.id, SCRATCH_WORKSPACE_INSTRUCTIONS);
    return scratch;
  }
}
