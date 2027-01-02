import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { BuiltinSkillsService, SkillFsPath } from "../../packages/builtin-skills/src/index.ts";
import { useBuiltinSkillsProvider, useBuiltinSkillsRoot } from "../../packages/builtin-skills/src/setups.ts";
import { CwdService } from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import { useSkillTool as useDshSkillTool } from "../../packages/dsh-tools/src/setups.ts";
import { FsService } from "../../packages/fs/src/index.ts";
import { NodeFsService } from "../../packages/fs-node/src/index.ts";
import { useLocalOsFsProvider } from "../../packages/fs-node/src/setups.ts";
import { HarnessIdentityService } from "../../packages/harness-identity/src/index.ts";
import { useSkillTool as useKimiSkillTool } from "../../packages/kimi-tools/src/setups.ts";
import { BuiltinSkillSource, ProjectSkillSource, SkillsService } from "../../packages/skills/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";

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

    vi.stubEnv("HOME", home);
    onTestFinished(() => vi.unstubAllEnvs());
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

  it("preserves scope in readDir entries so scoped builtin skills are discovered", async () => {
    const rootScope = di.Scope.createRoot();
    rootScope.provideAll([
      di.createDescriptor(CwdService, makeTempDir()),
      di.createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      di.createDescriptor(NodeFsService, { overrideId: `fsi_test_${crypto.randomUUID()}` }),
      FsService,
    ]);
    await rootScope.ready();

    const sessionScope = rootScope.createChild({ id: "session_test_scope" });
    sessionScope.provideAll([BuiltinSkillsService, SkillsService]);
    try {
      sessionScope.setup(() => {
        useBuiltinSkillsProvider();
        useBuiltinSkillsRoot();
        di.inject(BuiltinSkillsService).useSkill("scoped-skill", {
          "SKILL.md": "---\nname: scoped-skill\ndescription: scoped builtin skill\n---\nBody",
        });
      });
      await sessionScope.ready();

      const discovered = await sessionScope.get(SkillsService).discover();
      const found = discovered.find((s) => s.name === "scoped-skill");
      expect(found).toBeDefined();
      expect(found?.path.display).toBe("skill://session_test_scope/scoped-skill/SKILL.md");
    } finally {
      sessionScope.dispose();
      rootScope.dispose();
    }
  });
});
