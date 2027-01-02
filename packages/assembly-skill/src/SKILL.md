---
name: harness-assembly
description: Use when creating, deriving, or customizing a Harness Agent Preset, building a specialized subagent preset (e.g. read-only reviewer, custom tools/hooks/prompts) from Pi/Codex/DSH/Kimi, adding or removing plugins in a preset, or resolving hook-ordering, service-override, DuplicateVariantError, or duplicate-key conflicts. Handles AgentPreset subclasses, defineSetup/useSetupOverride interception, and SubagentService preset loading.
---

# Harness Assembly

Author and customize Harness `AgentPreset` modules as executable TypeScript. Built-in presets live at `{{HARNESS_REPO_ROOT}}/packages/<preset-package>/src/preset.ts` (e.g. `pi-coding-agent`, `codex-coding-agent`, `dsh-coding-agent`, `kimi-coding-agent`).

## Choose the Path

| Goal | Action |
|------|--------|
| Customize an existing preset (remove tools, change args, reorder hooks, add plugins) | Subclass it (`extends PiCodingAgentPreset`, etc.), call `useSetupOverride` before `super.setup()`, add extra `use*()` / `useServices()` |
| Build a preset with no shared base | Subclass `AgentPreset` directly and implement `setup()` |
| Run the custom preset for a delegated task | Pass its `FsPath` to `SubagentService.create({ preset: fsPath })` (no global registration needed) |
| Mount the custom preset in an app's preset list | Register via `useAgentPresetModule(fsPath)` in the app's setup |
| Resolve a hook-ordering, service-replacement, or duplicate-key conflict | Classify as Knowledge Gap vs Authority Gap below before editing |

## Do

1. **Inspect the base preset**: Read `{{HARNESS_REPO_ROOT}}/packages/<preset-package>/src/preset.ts` to identify the exact `defineSetup` functions (`use*`) and DI services it registers.
2. **Write the delta**: Create a `.ts` file extending the base preset class.
   - **Omit**: `useSetupOverride(target, () => {})`
   - **Reconfigure args**: `useSetupOverride(target, (orig, ...args) => orig(modifiedArgs))`
   - **Wrap / reorder**: `useSetupOverride(target, (orig, ...args) => { useBefore(); orig(...args); useAfter(); })`
   - **Replace setup**: `useSetupOverride(target, () => useReplacement())`
   - **Replace DI service**: `useServices([[BaseService, CustomService]])` before `super.setup()` (the first provide of an id in a setup run wins)
   - **Inherit upstream**: Call `super.setup()` **after** all `useSetupOverride(...)` calls and service replacements.
3. **Export the preset class**: Decorate the class with a unique scoped `@variant("<author>:<name>:preset")`, implement `override get id(): AgentPresetId`, and `export default MyPreset;`.
4. **Resolve conflicts by gap type**:

| Conflict Type | Meaning | Required Action |
|---------------|---------|-----------------|
| **Knowledge gap** | One technically sound resolution exists (dependency order, compaction vs retry on `handleError`, duplicate key from an unneeded tool) | Resolve directly in code with a 1-line comment explaining why |
| **Authority gap** | Value trade-off with no single right answer (e.g. cost guard vs goal continuation priority, tool permission scope) | Explain the concrete behavioral difference to the user, wait for their choice, then edit |

## Show

```ts
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { inject, useServices, useSetupOverride } from "@harness/di";
import { PiCodingAgentPreset } from "@harness/pi-coding-agent";
import { PiCompactionService } from "@harness/pi-compaction";
import { useCompactionHandleErrorHook } from "@harness/pi-compaction/setups";
import { usePiCompactionBudgetHook } from "@harness/pi-prompt/setups";
import { useBashTool, useEditTool, useWriteTool } from "@harness/pi-tools/setups";
import { variant } from "@harness/variants";

@variant("local:reviewer:preset")
export class ReviewerPreset extends PiCodingAgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("reviewer");
  }

  override get name() {
    return "Read-Only Reviewer";
  }

  override get description() {
    return "Pi coding agent without write, edit, or bash tools";
  }

  override setup(): void {
    // Register overrides before super.setup()
    useSetupOverride(useWriteTool, () => {});
    useSetupOverride(useEditTool, () => {});
    useSetupOverride(useBashTool, () => {});

    useSetupOverride(usePiCompactionBudgetHook, () => {
      inject(PiCompactionService).hooks.maxTokens.use(() => 32_000);
    });

    useSetupOverride(useCompactionHandleErrorHook, (orig, ...args) => {
      // Insert custom error hook ahead of compaction
      // useMyCostGuardHook();
      orig(...args);
    });

    // Replace a base service before super.setup(); the first provide of an id wins
    // useServices([[PiPromptService, CustomPromptService]]);

    super.setup();

    // Add new services/setups
  }
}

export default ReviewerPreset;
```

## Guard

| Pitfall | Rule |
|---------|------|
| Copying an entire built-in `preset.ts` | Do not copy-paste when `extends` + `useSetupOverride` expresses the delta; copying loses automatic upstream updates and compile-time signature checks |
| Calling `useSetupOverride` after `super.setup()` | Overrides only intercept subsequent calls within the current setup and its nested setups; always register overrides before `super.setup()` |
| Replacing a service after `super.setup()` | Within one setup run the first provide of an id wins, so a later `useServices([[Base, Custom]])` is ignored; provide it before `super.setup()` |
| Passing a plain helper to `useSetupOverride` | Target must be created with `defineSetup()`, or `useSetupOverride` throws |
| Reusing a parent's `@variant` or `id` | Always assign a unique scoped `@variant("<author>:<name>:preset")` and unique `id`; duplicates throw `DuplicateVariantError` or registry conflict errors |
| Setting `modulePath` manually | Omit `modulePath`; `SubagentService.create({ preset: fsPath })` and `useAgentPresetModule(fsPath)` instantiate the default-exported class with `modulePath` automatically for restart recovery |
| Relying only on omitting tools for hard invariants | Upstream may add new write tools later; enforce strict invariants (e.g. read-only) in a `ToolCallService` / hook guard in addition to omitting tools |
| Ignoring duplicate-key errors | Keyed registries (`ToolCallService`, `SlashCommandRegistry`, `AgentPresetRegistry`, `ProviderManagerService`, `BuiltinSkillsService`) fail loud on duplicate keys; omit or replace the conflicting registration explicitly |

## Check

Before finishing a preset change, verify:
- [ ] Class has a unique scoped `@variant("<author>:<name>:preset")`, a unique `id`, and the module default-exports the `AgentPreset` subclass.
- [ ] All `useSetupOverride` calls target `defineSetup` units and run before `super.setup()`; service replacements are provided before it too.
- [ ] No manual `modulePath`, no JSON/YAML assembly wrapper, and no unresolved duplicate keys or TypeScript errors.
