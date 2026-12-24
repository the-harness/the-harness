import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

const harness = await createHarnessModules();
afterAll(() => harness.close());
const [
  di, { CwdService }, { FsService, OsFsPath }, { NodeFsService }, { useLocalOsFsProvider },
  { HarnessIdentityService }, { SqliteService },
  { renderSkillListing }, { useSkillTool },
  { BuiltinSkillSource, ExtraSkillSource, ProjectSkillSource, SkillsService, UserSkillSource, stripFrontmatter },
  { SkillSlashCommand, SlashCommandRegistry }, { ToolCallService },
] = await Promise.all([
  harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
  harness.load<typeof import("../../packages/cwd/src/index.ts")>("/packages/cwd/src/index.ts"),
  harness.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
  harness.load<typeof import("../../packages/fs-node/src/index.ts")>("/packages/fs-node/src/index.ts"),
  harness.load<typeof import("../../packages/fs-node/src/setups.ts")>("/packages/fs-node/src/setups.ts"),
  harness.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts"),
  harness.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
  harness.load<typeof import("../../packages/kimi-prompt/src/promptContext.ts")>("/packages/kimi-prompt/src/promptContext.ts"),
  harness.load<typeof import("../../packages/kimi-tools/src/setups.ts")>("/packages/kimi-tools/src/setups.ts"),
  harness.load<typeof import("../../packages/skills/src/index.ts")>("/packages/skills/src/index.ts"),
  harness.load<typeof import("../../packages/slash-commands/src/index.ts")>("/packages/slash-commands/src/index.ts"),
  harness.load<typeof import("../../packages/tool-call/src/index.ts")>("/packages/tool-call/src/index.ts"),
]);

function createSkillsScope(cwd: string, extra: di.ServiceEntries = []) {
  const scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(CwdService, cwd),
    di.createDescriptor(SqliteService, { path: ":memory:" }),
    HarnessIdentityService,
    di.createDescriptor(NodeFsService, { overrideId: `fsi_test_${crypto.randomUUID()}` }),
    FsService,
    SkillsService,
    ...extra,
  ]);
  scope.setup(() => {
    useLocalOsFsProvider();
  });
  return scope;
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-skills-e2e-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("skills roots hook and bug fixes", () => {
  it("computes roots and priorities via hooks.roots and anchors with ExtensibleVariants sources", async () => {
    const root = makeTempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    const cwd = join(project, "packages", "app");
    mkdirSync(join(home, ".agents", "skills", "shared"), { recursive: true });
    mkdirSync(join(home, ".kimi-code", "skills", "shared"), { recursive: true });
    mkdirSync(join(project, ".git"), { recursive: true });
    mkdirSync(join(project, ".agents", "skills", "shared"), { recursive: true });
    mkdirSync(join(project, ".kimi-code", "skills", "brand-only"), { recursive: true });
    mkdirSync(cwd, { recursive: true });

    writeFileSync(
      join(home, ".agents", "skills", "shared", "SKILL.md"),
      "---\nname: shared\ndescription: user agents\n---\n",
    );
    writeFileSync(
      join(home, ".kimi-code", "skills", "shared", "SKILL.md"),
      "---\nname: shared\ndescription: user kimi\n---\n",
    );
    writeFileSync(
      join(project, ".agents", "skills", "shared", "SKILL.md"),
      "---\nname: shared\ndescription: project agents\n---\n",
    );
    writeFileSync(
      join(project, ".kimi-code", "skills", "brand-only", "SKILL.md"),
      "---\nname: brand-only\ndescription: project kimi\n---\n",
    );

    const previousHome = process.env.HOME;
    process.env.HOME = home;
    const scope = createSkillsScope(cwd);
    try {
      await scope.ready();
      const skills = scope.get(SkillsService);
      const harnessId = scope.get(HarnessIdentityService).id;
      scope.run(() => {
        skills.hooks.roots.use((_, next) => [
          {
            directory: OsFsPath.create({ harnessId, path: join(home, ".kimi-code", "skills") }),
            source: UserSkillSource.create(),
          },
          ...next(),
        ]);
        skills.hooks.roots.use((_, next) => [
          {
            directory: OsFsPath.create({ harnessId, path: join(project, ".kimi-code", "skills") }),
            source: ProjectSkillSource.create(),
          },
          ...next(),
        ]);
      });

      const found = await skills.discover();
      const shared = found.find((s) => s.name === "shared");
      expect(shared?.description).toBe("project agents");
      expect(shared?.source).toBeInstanceOf(ProjectSkillSource);
      const brandOnly = found.find((s) => s.name === "brand-only");
      expect(brandOnly?.description).toBe("project kimi");
      expect(brandOnly?.source).toBeInstanceOf(ProjectSkillSource);
    } finally {
      process.env.HOME = previousHome;
      scope.dispose();
    }
  });

  it("deduplicates symlinked roots by realpath and keeps the highest priority", async () => {
    const root = makeTempDir();
    const home = join(root, "home");
    const cwd = join(root, "project");
    mkdirSync(join(home, ".agents", "skills", "linked"), { recursive: true });
    mkdirSync(cwd, { recursive: true });
    symlinkSync(join(home, ".agents", "skills"), join(root, "alias-skills"));
    writeFileSync(
      join(home, ".agents", "skills", "linked", "SKILL.md"),
      "---\nname: linked\ndescription: symlinked\n---\n",
    );

    const previousHome = process.env.HOME;
    process.env.HOME = home;
    const scope = createSkillsScope(cwd);
    try {
      await scope.ready();
      const skills = scope.get(SkillsService);
      const harnessId = scope.get(HarnessIdentityService).id;
      scope.run(() => {
        skills.useRoot(OsFsPath.create({ harnessId, path: join(root, "alias-skills") }));
      });
      const roots = skills.roots();
      expect(roots.filter((r) => r.source instanceof UserSkillSource)).toHaveLength(0);
      expect(roots.some((r) => r.source instanceof ExtraSkillSource)).toBe(true);
      expect((await skills.discover()).filter((s) => s.name === "linked")).toHaveLength(1);
    } finally {
      process.env.HOME = previousHome;
      scope.dispose();
    }
  });

  it("renders project skills once without duplicating under User and excludes disable-model-invocation", () => {
    const h = "h" as any;
    const listing = renderSkillListing(
      [
        {
          name: "proj-skill",
          description: "Project skill",
          path: OsFsPath.create({ harnessId: h, path: "/repo/.agents/skills/proj/SKILL.md" }),
          source: ProjectSkillSource.create(),
        },
        {
          name: "user-skill",
          description: "User skill",
          path: OsFsPath.create({ harnessId: h, path: "/home/u/.agents/skills/user/SKILL.md" }),
          source: UserSkillSource.create(),
        },
        {
          name: "builtin-skill",
          description: "Built-in skill",
          path: OsFsPath.create({ harnessId: h, path: "/builtin/SKILL.md" }),
          source: BuiltinSkillSource.create(),
        },
        {
          name: "hidden-skill",
          description: "Hidden",
          path: OsFsPath.create({ harnessId: h, path: "/repo/.agents/skills/hidden/SKILL.md" }),
          source: ProjectSkillSource.create(),
          disableModelInvocation: true,
        },
      ],
      { roots: ["/home/u/.agents/skills", "/repo/.agents/skills"] },
    );

    expect(listing).toContain("### Project\n- proj-skill: Project skill");
    expect(listing).toContain("### User\n- user-skill: User skill");
    expect(listing).toContain("### Built-in\n- builtin-skill: Built-in skill");
    expect(listing.match(/proj-skill/g)).toHaveLength(1);
    expect(listing).not.toContain("hidden-skill");
    expect(listing).toContain("### Skill roots\n- `/home/u/.agents/skills`\n- `/repo/.agents/skills`");
  });

  it("reactively updates SlashCommandRegistry when hooks.roots is registered later", async () => {
    const root = makeTempDir();
    const home = join(root, "home");
    const cwd = join(root, "project");
    const extra = join(root, "preset-skills");
    mkdirSync(join(extra, "hello"), { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(
      join(extra, "hello", "SKILL.md"),
      "---\nname: hello\ndescription: Say hello\n---\nHello body",
    );

    const previousHome = process.env.HOME;
    process.env.HOME = home;
    const scope = createSkillsScope(cwd, [SlashCommandRegistry]);
    try {
      await scope.ready();
      const skills = scope.get(SkillsService);
      const harnessId = scope.get(HarnessIdentityService).id;
      const registry = scope.get(SlashCommandRegistry);
      scope.run(() => {
        registry.hooks.collect.use((_, next) => [
          ...skills.current.value.map((skill) =>
            Object.assign(new SkillSlashCommand(), { name: skill.name, description: skill.description }),
          ),
          ...next(),
        ]);
      });

      expect(registry.commands.value).toEqual([]);
      scope.run(() => {
        skills.useRoot(OsFsPath.create({ harnessId, path: extra }));
      });
      await skills.refresh();
      expect(registry.commands.value.map((cmd) => cmd.name)).toEqual(["hello"]);
    } finally {
      process.env.HOME = previousHome;
      scope.dispose();
    }
  });

  it("strips frontmatter and rejects disable-model-invocation in Skill tool", async () => {
    const root = makeTempDir();
    const home = join(root, "home");
    const cwd = join(root, "project");
    mkdirSync(join(cwd, ".agents", "skills", "manual"), { recursive: true });
    writeFileSync(
      join(cwd, ".agents", "skills", "manual", "SKILL.md"),
      "---\nname: manual\ndescription: Manual only\ndisable-model-invocation: true\n---\nSecret body",
    );

    expect(stripFrontmatter("---\nname: x\n---\nBody line").trim()).toBe("Body line");

    const previousHome = process.env.HOME;
    process.env.HOME = home;
    const scope = createSkillsScope(cwd, [ToolCallService]);
    try {
      scope.setup(() => {
        useSkillTool();
      });
      await scope.ready();
      const tool = scope.get(ToolCallService).tools.find((t) => t.name === "Skill")!;
      await expect(tool.execute({ skill: "manual" }, {} as never)).rejects.toThrow(
        'Skill "manual" can only be triggered by the user (model invocation is disabled).',
      );
    } finally {
      process.env.HOME = previousHome;
      scope.dispose();
    }
  });
});
