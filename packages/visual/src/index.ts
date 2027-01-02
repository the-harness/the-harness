import { basename, resolve } from "node:path";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { SessionDigestService } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { WorkspaceCatalog, workspaceFolders } from "@harness/workspace-catalog";
import { extractVisualTitle, type VisualDocument } from "./contract.ts";

export * from "./contract.ts";

const MAX_VISUAL_BYTES = 2 * 1024 * 1024;
const decoder = new TextDecoder();

export class VisualService {
  private readonly fs = inject(FsService);
  private readonly cwd = optionalInject(CwdService);
  private readonly digest = optionalInject(SessionDigestService);
  private readonly workspaces = optionalInject(WorkspaceCatalog);
  private readonly harnessIdentity = inject(HarnessIdentityService);

  private resolveCwd(): string {
    if (this.cwd) return this.cwd.cwd;
    const workspaceId = this.digest?.get(sessionWorkspaceIdField);
    const folder = workspaceId ? workspaceFolders(this.workspaces?.resolveBinding(workspaceId))[0] : undefined;
    return folder?.path ?? process.cwd();
  }

  async readFile(inputPath: string, signal?: AbortSignal): Promise<VisualDocument> {
    const resolved = resolve(this.resolveCwd(), inputPath.trim());
    const fsPath = OsFsPath.create({
      harnessId: this.harnessIdentity.id,
      path: resolved,
    });
    const result = await this.fs.read(fsPath, { maxBytes: MAX_VISUAL_BYTES }, signal);
    if (result.tooLarge) {
      throw new Error(`Visual file exceeds ${MAX_VISUAL_BYTES} bytes: ${resolved}`);
    }
    const html = decoder.decode(result.bytes);
    if (!html.trim()) {
      throw new Error(`Visual file is empty: ${resolved}`);
    }
    const title = extractVisualTitle(html, basename(resolved) || "Visualization");
    return { path: resolved, title, html };
  }
}
