import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { WorkspaceCatalog, type Workspace } from "@harness/workspace-catalog";
import { ScratchWorkspaceRpcContract } from "./contract.ts";

export const SCRATCH_WORKSPACE_ID = "scratch";
export const SCRATCH_WORKSPACE_DIR = join(homedir(), ".harness", "scratch");
export const SCRATCH_WORKSPACE_INSTRUCTIONS = [
  "This is a shared scratch workspace used across unrelated tasks and sessions.",
  "Files created or modified here may be shared with or left over from other conversations.",
  "Keep your work isolated (for example, create a task-specific subfolder or temporary path when writing files) and avoid relying on, modifying, or deleting existing files unless they are explicitly part of the current request.",
].join(" ");

export class ScratchWorkspaceService {
  readonly #catalog = inject(WorkspaceCatalog);
  readonly dir = SCRATCH_WORKSPACE_DIR;

  ensure(): Workspace {
    mkdirSync(this.dir, { recursive: true });
    const existing = this.#catalog.host.items.find((item) => item.id === SCRATCH_WORKSPACE_ID);
    if (existing) return existing;
    const scratch: Workspace = {
      id: SCRATCH_WORKSPACE_ID,
      name: "Scratch",
      folders: [this.dir],
      instructions: SCRATCH_WORKSPACE_INSTRUCTIONS,
    };
    this.#catalog.host.items.push(scratch);
    return scratch;
  }
}

export function useScratchWorkspaceHandlers(): void {
  const scratchWorkspace = inject(ScratchWorkspaceService);
  inject(RpcServerService).useHandlers(ScratchWorkspaceRpcContract, {
    ensure: () => scratchWorkspace.ensure(),
  });
}
