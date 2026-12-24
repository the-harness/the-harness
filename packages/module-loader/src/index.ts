import { pathToFileURL } from "node:url";
import { optionalInject } from "@harness/di";
import { OsFsPath, type FsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";

const inViteRunner = Boolean(
  (import.meta as { readonly env?: unknown }).env && process.env["HARNESS_INSTALLED"] !== "1",
);

export class ModuleLoaderService {
  private readonly identity = optionalInject(HarnessIdentityService);

  private isLocalOsPath(path: FsPath): path is OsFsPath {
    return (
      path instanceof OsFsPath &&
      path.executorId === undefined &&
      (this.identity === undefined || path.harnessId === this.identity.id)
    );
  }

  async load<T = unknown>(entry: FsPath): Promise<T> {
    if (!this.isLocalOsPath(entry)) {
      throw new Error(`Cannot load non-local module '${entry.display}'.`);
    }
    const specifier = inViteRunner
      ? entry.path.replaceAll("\\", "/")
      : pathToFileURL(entry.path).href;
    return (await import(specifier)) as T;
  }
}
