import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("isolates relative guidance and skill roots in two live cwd scopes", async () => {
  const modules = await createHarnessModules();
  const directory = mkdtempSync(join(tmpdir(), "workspace-context-"));
  const di = await modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts");
  const { CwdService } = await modules.load<typeof import("../../packages/cwd/src/index.ts")>("/packages/cwd/src/index.ts");
  const { FsService, OsFsPath } = await modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts");
  const { NodeFsService } = await modules.load<typeof import("../../packages/fs-node/src/index.ts")>("/packages/fs-node/src/index.ts");
  const { useLocalOsFsProvider } = await modules.load<typeof import("../../packages/fs-node/src/setups.ts")>("/packages/fs-node/src/setups.ts");
  const { HarnessIdentityService } = await modules.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts");
  const { SqliteService } = await modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts");
  const { AgentsMdService } = await modules.load<typeof import("../../packages/agents-md/src/index.ts")>("/packages/agents-md/src/index.ts");
  const { SkillsService, ExtraSkillSource } = await modules.load<typeof import("../../packages/skills/src/index.ts")>("/packages/skills/src/index.ts");
  const scopes = ["a", "b"].map((name) => {
    const cwd = join(directory, name);
    mkdirSync(join(cwd, "guidance"), { recursive: true });
    mkdirSync(join(cwd, "skills", "example"), { recursive: true });
    writeFileSync(join(cwd, "AGENTS.md"), name);
    writeFileSync(join(cwd, "guidance", "AGENTS.md"), `extra ${name}`);
    writeFileSync(join(cwd, "skills", "example", "SKILL.md"), `---\nname: example\ndescription: ${name}\n---\n`);
    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(CwdService, cwd),
      di.createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      di.createDescriptor(NodeFsService, { overrideId: `fsi_test_${crypto.randomUUID()}` }),
      FsService,
      AgentsMdService,
      SkillsService,
    ]);
    scope.setup(() => {
      useLocalOsFsProvider();
    });
    return scope;
  });
  try {
    await Promise.all(scopes.map((scope) => scope.ready()));
    for (const [index, name] of ["a", "b"].entries()) {
      const scope = scopes[index]!;
      const cwd = join(directory, name);
      scope.run(() => {
        const harnessId = scope.get(HarnessIdentityService).id;
        const skillsPath = OsFsPath.create({ harnessId, path: join(cwd, "skills") });
        scope.get(AgentsMdService).useSearchDir("guidance");
        scope.get(SkillsService).useRoot(skillsPath);
        scope.get(SkillsService).hooks.roots.use((_, next) => [
          { directory: skillsPath, source: ExtraSkillSource.create() },
          ...next(),
        ]);
      });
      const guidance = scope.get(AgentsMdService).discover(".").filter((file) => file.path.startsWith(directory));
      expect(guidance.map((file) => file.content)).toEqual([`extra ${name}`, name]);
      expect((await scope.get(SkillsService).discover()).find((skill) => skill.name === "example")?.description).toBe(name);
      expect(scope.get(SkillsService).roots().filter((root) => root.directory.display === join(cwd, "skills"))).toHaveLength(1);
    }
  } finally {
    scopes.forEach((scope) => scope.dispose());
    rmSync(directory, { recursive: true, force: true });
    await modules.close();
  }
});

