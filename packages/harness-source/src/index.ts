import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { OsFsPath, type FsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { useFsNamespace } from "@harness/the-tools";
import skillContent from "./SKILL.md?raw";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");
const PACKAGES_ROOT = resolve(REPO_ROOT, "packages");
const APPS_ROOT = resolve(REPO_ROOT, "apps");

function detectCurrentAppRoot(): string | undefined {
  const candidates = [process.argv[1], ...process.argv.slice(2), process.cwd()];
  const prefix = APPS_ROOT + sep;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = resolve(candidate);
    if (!resolved.startsWith(prefix)) continue;
    const [appName] = resolved.slice(prefix.length).split(sep);
    if (!appName) continue;
    const appDir = resolve(APPS_ROOT, appName);
    if (existsSync(appDir)) return appDir;
  }
  return undefined;
}

function resolveInside(root: string, rel: string, rawPath: string): string {
  const target = rel ? resolve(root, rel) : root;
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`Path escapes HarnessSource root: "${rawPath}".`);
  }
  return target;
}

export const useHarnessSource = defineSetup(() => {
  const harnessId = inject(HarnessIdentityService).id;
  const appRoot = detectCurrentAppRoot();

  const resolveHarnessSourcePath = (rawPath: string): FsPath => {
    const clean = (rawPath.startsWith("@") ? rawPath.slice(1) : rawPath).replace(/^\/+/, "");
    if (!clean || clean === ".") {
      throw new Error(
        appRoot
          ? 'Specify "packages" or "app" as path in HarnessSource.'
          : 'Specify "packages" as path in HarnessSource.',
      );
    }

    const slashIndex = clean.indexOf("/");
    const head = slashIndex === -1 ? clean : clean.slice(0, slashIndex);
    const rest = slashIndex === -1 ? "" : clean.slice(slashIndex + 1);

    if (head === "packages") {
      return OsFsPath.create({ harnessId, path: resolveInside(PACKAGES_ROOT, rest, rawPath) });
    }
    if (head === "app") {
      if (!appRoot) {
        throw new Error("Current app root is unavailable in HarnessSource.");
      }
      return OsFsPath.create({ harnessId, path: resolveInside(appRoot, rest, rawPath) });
    }

    throw new Error(`Unknown HarnessSource root "${head}". Expected "packages" or "app".`);
  };

  useFsNamespace({
    name: "HarnessSource",
    description: appRoot
      ? "Harness source code (read-only virtual FS: packages/ and app/)"
      : "Harness source code (read-only virtual FS: packages/)",
    resolvePath: resolveHarnessSourcePath,
    defaultLsRoot: async () => (appRoot ? ["packages/", "app/"] : ["packages/"]),
    readonly: true,
  });

  optionalInject(BuiltinSkillsService)?.useSkill("harness-source", { "SKILL.md": skillContent });
});
