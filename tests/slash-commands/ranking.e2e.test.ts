import { describe, expect, it } from "vite-plus/test";
import { filterSlashCommands } from "../../packages/chat-composer/src/ui/slashFilter.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function cmd(name: string, description: string) {
  return { name, description, execute: () => {} };
}

describe("slash command ranking and ordering", () => {
  it("ranks exact name matches ahead of prefix, substring, and description matches", () => {
    const commands = [
      cmd("paseo-advisor", "Get an outside take without delegating"),
      cmd("side-helper", "Helper for side tasks"),
      cmd("my-side-tool", "Another tool"),
      cmd("side", "Start a side chat from this session"),
      cmd("paseo-committee", "Hard planning problem committee"),
      cmd("plan-review", "Review a plan"),
      cmd("plan", "Toggle plan mode"),
    ];

    expect(filterSlashCommands(commands, "side").map((c) => c.name)).toEqual([
      "side",
      "side-helper",
      "my-side-tool",
      "paseo-advisor",
    ]);

    expect(filterSlashCommands(commands, "plan").map((c) => c.name)).toEqual([
      "plan",
      "plan-review",
      "paseo-committee",
    ]);
  });

  it("orders builtin and extension/backend commands ahead of skill commands", async () => {
    const modules = await createHarnessModules();
    try {
      const [di, slashUi, skillsUi, composerUi, commandsMod] = await Promise.all([
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/slash-commands/src/ui/index.ts")>(
          "/packages/slash-commands/src/ui/index.ts",
        ),
        modules.load<typeof import("../../packages/skills/src/ui/index.ts")>(
          "/packages/skills/src/ui/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-composer/src/ui/index.ts")>(
          "/packages/chat-composer/src/ui/index.ts",
        ),
        modules.load<typeof import("../../packages/ui-chat-workbench/src/commands.ts")>(
          "/packages/ui-chat-workbench/src/commands.ts",
        ),
      ]);

      const root = di.Scope.createRoot();
      try {
        const fakeSkills = {
          skills: {
            value: [
              { name: "paseo-advisor", description: "Get an outside take" },
              { name: "side-skill", description: "Skill with side prefix" },
            ],
          },
          expand: async () => "",
        };
        const fakeComposer = {
          draft: { value: { blocks: [] } },
          send: async () => {},
        };
        root.provideAll([
          slashUi.UiSlashCommandsService,
          [skillsUi.UiSkillsService, class extends skillsUi.UiSkillsService {
            constructor() { return fakeSkills as never; }
          }],
          [composerUi.UiComposerService, class extends composerUi.UiComposerService {
            constructor() { return fakeComposer as never; }
          }],
        ]);
        await root.ready();

        root.run(() => {
          commandsMod.registerChatSlashCommands(
            { sessionId: "s1" as never, abort: () => {} },
            {} as never,
            {} as never,
            undefined,
          );
          root.get(slashUi.UiSlashCommandsService).hooks.collect.use((_, next) => [
            ...next(),
            cmd("side", "Start a side chat from this session"),
          ]);
        });

        const names = root.get(slashUi.UiSlashCommandsService).commands.value.map((c) => c.name);
        expect(names.indexOf("side")).toBeGreaterThan(-1);
        expect(names.indexOf("side")).toBeLessThan(names.indexOf("paseo-advisor"));
        expect(names.indexOf("side")).toBeLessThan(names.indexOf("side-skill"));
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
    }
  });
});
