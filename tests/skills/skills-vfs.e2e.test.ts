import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

const harness = await createHarnessModules();
afterAll(() => harness.close());
const [
  di,
  { CwdService },
  { FsService },
  { NodeFsService },
  { useLocalOsFsProvider },
  { HarnessIdentityService },
  { SqliteService },
  { BuiltinSkillsService, SkillFsPath },
  { useBuiltinSkillsProvider },
  { BuiltinSkillSource, ProjectSkillSource, SkillsService },
  { ToolCallService },
  { useSkillTool: useDshSkillTool },
  { useSkillTool: useKimiSkillTool },
] = await Promise.all([
  harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
  harness.load<typeof import("../../packages/cwd/src/index.ts")>("/packages/cwd/src/index.ts"),
  harness.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
  harness.load<typeof import("../../packages/fs-node/src/index.ts")>("/packages/fs-node/src/index.ts"),
  harness.load<typeof import("../../packages/fs-node/src/setups.ts")>("/packages/fs-node/src/setups.ts"),
  harness.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts"),
  harness.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
  harness.load<typeof import("../../packages/builtin-skills/src/index.ts")>("/packages/builtin-skills/src/index.ts"),
  harness.load<typeof import("../../packages/builtin-skills/src/setups.ts")>("/packages/builtin-skills/src/setups.ts"),
  harness.load<typeof import("../../packages/skills/src/index.ts")>("/packages/skills/src/index.ts"),
  harness.load<typeof import("../../packages/tool-call/src/index.ts")>("/packages/tool-call/src/index.ts"),
  harness.load<typeof import("../../packages/dsh-tools/src/setups.ts")>("/packages/dsh-tools/src/setups.ts"),
  harness.load<typeof import("../../packages/kimi-tools/src/setups.ts")>("/packages/kimi-tools/src/setups.ts"),
]);

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-skills-vfs-e2e-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("builtin-skills VFS and SkillsService FsPath roots", () => {
  it("normalizes SkillFsPath, joins relative segments, and blocks root escapes", () => {
    const root = SkillFsPath.create({ skill: "", path: "" });
    expect(root.display).toBe("skill://");

    const skillDir = root.join("browser-use");
    expect(skillDir.display).toBe("skill://browser-use");
    expect(skillDir.basename).toBe("browser-use");

    const ref = skillDir.join("references", "./api.md");
    expect(ref.display).toBe("skill://browser-use/references/api.md");
    expect(ref.relativeTo(skillDir)).toBe("references/api.md");

    expect(() => skillDir.join("..", "..", "etc", "passwd")).toThrow();
  });

  it("mounts builtin skills on FsService, watches changes, and lets user/project skills override them", async () => {
    const root = makeTempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    mkdirSync(join(project, ".git"), { recursive: true });
    mkdirSync(join(project, ".agents", "skills", "overridden"), { recursive: true });
    writeFileSync(
      join(project, ".agents", "skills", "overridden", "SKILL.md"),
      "---\nname: overridden\ndescription: project override\n---\nProject body\n",
    );

    const previousHome = process.env.HOME;
    process.env.HOME = home;
    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(CwdService, project),
      di.createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      di.createDescriptor(NodeFsService, { overrideId: `fsi_test_${crypto.randomUUID()}` }),
      FsService,
      BuiltinSkillsService,
      SkillsService,
    ]);
    try {
      scope.setup(() => {
        useLocalOsFsProvider();
        useBuiltinSkillsProvider();
        const builtins = di.inject(BuiltinSkillsService);
        builtins.useSkill("browser-use", {
          "SKILL.md": "---\nname: browser-use\ndescription: builtin browser skill\n---\nRead references/api.md",
          "references/api.md": "# Browser API\nUse browser_snapshot.",
        });
        builtins.useSkill("overridden", {
          "SKILL.md": "---\nname: overridden\ndescription: builtin version\n---\nBuiltin body",
        });
        di.inject(SkillsService).useRoot(
          SkillFsPath.create({ skill: "", path: "" }),
          BuiltinSkillSource.create(),
        );
      });
      await scope.ready();

      const fs = scope.get(FsService);
      const skills = scope.get(SkillsService);

      const rootEntries = await fs.readDir(SkillFsPath.create({ skill: "", path: "" }));
      expect(rootEntries.entries.map((entry) => entry.name)).toEqual(["browser-use", "overridden"]);

      const rawRef = await fs.read(
        SkillFsPath.create({ skill: "browser-use", path: "references/api.md" }),
      );
      expect(new TextDecoder().decode(rawRef.bytes)).toContain("Use browser_snapshot.");

      const discovered = await skills.discover();
      const builtin = discovered.find((s) => s.name === "browser-use");
      expect(builtin?.source).toBeInstanceOf(BuiltinSkillSource);
      expect(builtin?.path.display).toBe("skill://browser-use/SKILL.md");
      expect(skills.current.value.some((s) => s.name === "browser-use")).toBe(true);

      const overridden = discovered.find((s) => s.name === "overridden");
      expect(overridden?.source).toBeInstanceOf(ProjectSkillSource);
      expect(overridden?.description).toBe("project override");

      const expanded = await skills.expand("browser-use");
      expect(expanded).toContain("References are relative to skill://browser-use.");
      expect(expanded).toContain("Read references/api.md");

      scope.run(() => {
        scope.get(BuiltinSkillsService).useSkill("dynamic-skill", {
          "SKILL.md": "---\nname: dynamic-skill\ndescription: added dynamically\n---\nDynamic body",
        });
      });
      await expect
        .poll(() => skills.current.value.some((s) => s.name === "dynamic-skill"))
        .toBe(true);
    } finally {
      process.env.HOME = previousHome;
      scope.dispose();
    }
  });

  it("lets dsh and kimi skill tools expand single-skill SkillFsPath roots", async () => {
    const cwd = makeTempDir();
    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(CwdService, cwd),
      di.createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      FsService,
      BuiltinSkillsService,
      SkillsService,
      ToolCallService,
    ]);
    try {
      scope.setup(() => {
        useBuiltinSkillsProvider();
        di.inject(BuiltinSkillsService).useSkill("browser-use", {
          "SKILL.md": "---\nname: browser-use\ndescription: builtin browser skill\n---\nSee references/api.md",
        });
        di.inject(SkillsService).useRoot(
          SkillFsPath.create({ skill: "browser-use", path: "" }),
          BuiltinSkillSource.create(),
        );
        useDshSkillTool();
      });
      await scope.ready();

      const toolCall = scope.get(ToolCallService);
      const [skillRes] = await toolCall.execute([
        { id: "c1", name: "skill", arguments: JSON.stringify({ name: "browser-use" }) },
      ] as any);

      expect(JSON.stringify(skillRes)).toContain("Base directory for this skill: skill://browser-use");
    } finally {
      scope.dispose();
    }

    const kimiScope = di.Scope.createRoot();
    kimiScope.provideAll([
      di.createDescriptor(CwdService, cwd),
      di.createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      FsService,
      BuiltinSkillsService,
      SkillsService,
      ToolCallService,
    ]);
    try {
      kimiScope.setup(() => {
        useBuiltinSkillsProvider();
        di.inject(BuiltinSkillsService).useSkill("browser-use", {
          "SKILL.md": "---\nname: browser-use\ndescription: builtin browser skill\n---\nSee ${KIMI_SKILL_DIR}/references/api.md",
        });
        di.inject(SkillsService).useRoot(
          SkillFsPath.create({ skill: "browser-use", path: "" }),
          BuiltinSkillSource.create(),
        );
        useKimiSkillTool();
      });
      await kimiScope.ready();

      const toolCall = kimiScope.get(ToolCallService);
      const [skillRes] = await toolCall.execute([
        { id: "k1", name: "Skill", arguments: JSON.stringify({ skill: "browser-use" }) },
      ] as any);

      expect(JSON.stringify(skillRes)).toContain("dir=\\\"skill://browser-use\\\"");
    } finally {
      kimiScope.dispose();
    }
  });
});
