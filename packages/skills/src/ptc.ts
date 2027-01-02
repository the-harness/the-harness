import { dirname, resolve } from "node:path";
import { defineSetup, inject } from "@harness/di";
import { OsFsPath, type FsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { useFsNamespace } from "@harness/the-tools";
import { SkillsService } from "./index.ts";

export const useSkillFsNamespace = defineSetup(() => {
  const skills = inject(SkillsService);
  const harnessId = inject(HarnessIdentityService).id;

  const resolveSkillPath = (rawPath: string): FsPath => {
    const clean = rawPath.replace(/^\/+/, "");
    if (!clean || clean === ".") {
      return skills.roots()[0]?.directory ?? OsFsPath.create({ harnessId, path: "." });
    }
    const [skillName, ...rest] = clean.split("/");
    const registered = skills.current.value.find((s) => s.name === skillName);
    if (registered) {
      if (registered.path instanceof OsFsPath) {
        const base = dirname(registered.path.path);
        return OsFsPath.create({
          harnessId: registered.path.harnessId,
          ...(registered.path.executorId !== undefined
            ? { executorId: registered.path.executorId }
            : {}),
          path: rest.length > 0 ? resolve(base, ...rest) : base,
        });
      }
      const joinable = registered.path as FsPath & {
        join?(...segments: readonly string[]): FsPath;
      };
      if (typeof joinable.join === "function") {
        return joinable.join("..", ...rest);
      }
    }
    throw new Error(`Unknown skill "${skillName}".`);
  };

  useFsNamespace({
    name: "SkillFs",
    description: "Registered skills root (read-only)",
    resolvePath: resolveSkillPath,
    defaultLsRoot: async () => skills.current.value.map((s) => `${s.name}/`),
    readonly: true,
  });
});
