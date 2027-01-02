import { AgentLoop } from "@harness/agent-loop";
import { ChatQueueService } from "@harness/chat-queue";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import {
  KimiExternalHooksService,
  type ExternalHookDef,
} from "@harness/kimi-external-hooks";
import {
  useKimiExternalBatchMessagesHook,
  useKimiExternalHandleOutputHook,
  useKimiExternalSessionHooks,
  useKimiExternalToolExecuteHook,
} from "@harness/kimi-external-hooks/setups";
import { SystemMessage, TextBlock, UserMessage } from "@harness/llm";
import { McpService, type McpServerConfig } from "@harness/mcp";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { SkillsService, type SkillRoot } from "@harness/skills";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { watchEffect } from "reactivity";
import { KimiPluginRegistry, KimiPluginSkillSource } from "./registry.ts";
import { PLUGIN_SECTIONS_MAX_BYTES, type KimiPluginManifest } from "./types.ts";

const PLUGIN_PROMPT_SECTION_ID = "kimi-plugins";

function expandCommandBody(body: string, args: string): string {
  const trimmed = args.trim();
  if (body.includes("$ARGUMENTS")) return body.replaceAll("$ARGUMENTS", trimmed);
  return trimmed ? `${body}\n\nARGUMENTS: ${trimmed}` : body;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function snapshotKey(plugins: readonly KimiPluginManifest[]): string {
  return plugins
    .map((plugin) => `${plugin.id}@${plugin.version}`)
    .sort()
    .join("|");
}

function collectSystemPromptSections(plugins: readonly KimiPluginManifest[]): string {
  const sections: string[] = [];
  let totalBytes = 0;
  for (const manifest of plugins) {
    if (!manifest.systemPrompt) continue;
    const section = `## Plugin: ${manifest.id}\n\n${manifest.systemPrompt}`;
    const size = Buffer.byteLength(section, "utf8");
    if (totalBytes + size > PLUGIN_SECTIONS_MAX_BYTES) break;
    totalBytes += size;
    sections.push(section);
  }
  return sections.join("\n\n");
}

function collectPluginSkillRoots(
  plugins: readonly KimiPluginManifest[],
  harnessId: HarnessId,
): SkillRoot[] {
  const roots: SkillRoot[] = [];
  for (const manifest of plugins) {
    const source = KimiPluginSkillSource.create({
      pluginId: manifest.id,
      skillInstructions: manifest.skillInstructions,
    });
    for (const directory of manifest.skillDirs) {
      roots.push({ directory: OsFsPath.create({ harnessId, path: directory }), source });
    }
    if (manifest.rootSkillFile) {
      roots.push({ directory: OsFsPath.create({ harnessId, path: manifest.root }), source });
    }
  }
  return roots;
}

function collectPluginHooks(plugins: readonly KimiPluginManifest[]): ExternalHookDef[] {
  return plugins.flatMap((manifest) =>
    manifest.hooks.map((hook) => ({
      ...hook,
      cwd: manifest.root,
      env: { KIMI_PLUGIN_ROOT: manifest.root },
    })),
  );
}

function collectPluginMcpConfigs(registry: KimiPluginRegistry): McpServerConfig[] {
  const configs: McpServerConfig[] = [];
  for (const manifest of registry.plugins.value) {
    for (const [serverName, server] of Object.entries(manifest.mcpServers)) {
      if (!registry.isMcpEnabled(manifest.id, serverName)) continue;
      const id = `plugin-${manifest.id}:${serverName}`;
      configs.push(
        server.transport === "stdio"
          ? {
              id,
              name: id,
              transport: "stdio",
              command: server.command,
              args: server.args ? [...server.args] : undefined,
              cwd: server.cwd ?? manifest.root,
              env: { ...server.env, KIMI_PLUGIN_ROOT: manifest.root },
            }
          : {
              id,
              name: id,
              transport: server.transport,
              url: server.url,
              headers: server.headers ? { ...server.headers } : undefined,
            },
      );
    }
  }
  return configs;
}

function setupPluginSession(registry: KimiPluginRegistry): void {
  const skills = optionalInject(SkillsService);
  const slashCommands = optionalInject(SlashCommandRegistry);
  const mcp = optionalInject(McpService);
  const externalHooks = optionalInject(KimiExternalHooksService);

  if (skills !== undefined) {
    const harnessId = inject(HarnessIdentityService).id;
    skills.hooks.roots.use((_, next) => [
      ...collectPluginSkillRoots(registry.plugins.value, harnessId),
      ...next(),
    ]);
  }

  if (slashCommands !== undefined) {
    const queue = optionalInject(ChatQueueService);
    slashCommands.hooks.collect.use((_, next) => {
      const pluginCommands = registry.plugins.value.flatMap((manifest) =>
        manifest.commands.map((command) =>
          BuiltinSlashCommand.create({
            name: `${manifest.id}:${command.name}`,
            description: command.description,
            execute: async (args?: string) => {
              await queue?.submit({
                message: UserMessage.create({
                  content: [
                    TextBlock.create({ text: expandCommandBody(command.body, args ?? "") }),
                  ],
                }),
              });
            },
          }),
        ),
      );
      return [...next(), ...pluginCommands];
    });
  }

  if (mcp !== undefined) {
    watchEffect((onCleanup) => {
      const cleanups = collectPluginMcpConfigs(registry).map((config) =>
        mcp.registerServer(config),
      );
      onCleanup(() => {
        for (const cleanup of cleanups) cleanup();
      });
    });
  }

  if (externalHooks !== undefined) {
    externalHooks.useHooks(() => collectPluginHooks(registry.plugins.value));
  }
}

function setupPluginAgent(registry: KimiPluginRegistry): void {
  const initialPlugins = registry.plugins.value;
  const initialSections = collectSystemPromptSections(initialPlugins);
  const initialSessionStarts = initialPlugins
    .filter((plugin) => plugin.sessionStartSkill)
    .map((plugin) => ({ pluginId: plugin.id, skillName: plugin.sessionStartSkill! }));
  const initialKey = snapshotKey(initialPlugins);

  let sessionStartInjected = false;
  let changeReminderInjected = false;

  useKimiExternalSessionHooks();
  useKimiExternalToolExecuteHook();
  useKimiExternalHandleOutputHook();
  useKimiExternalBatchMessagesHook();
  const loop = optionalInject(AgentLoop);
  const context = optionalInject(Context);

  if (loop !== undefined && context !== undefined) {
    inject(ModelInput).hooks.build.use((_history, next) => {
      if (context.length === 0 && initialSections.length > 0) {
        const section = SystemMessage.create({
          sectionId: PLUGIN_PROMPT_SECTION_ID,
          content: [TextBlock.create({ text: `# Plugin Instructions\n\n${initialSections}` })],
        });
        context.pending.unshift(section);
      }
      const injected: UserMessage[] = [];

      if (!sessionStartInjected && initialSessionStarts.length > 0) {
        sessionStartInjected = true;
        for (const entry of initialSessionStarts) {
          injected.push(
            UserMessage.create({
              content: [
                TextBlock.create({
                  text: `<plugin_session_start plugin="${escapeXml(entry.pluginId)}" skill="${escapeXml(entry.skillName)}">\nPlugin "${entry.pluginId}" recommends invoking skill "${entry.pluginId}:${entry.skillName}" at the start of this session.\n</plugin_session_start>`,
                }),
              ],
              triggersStep: false,
            }),
          );
        }
      }

      if (!changeReminderInjected && snapshotKey(registry.plugins.value) !== initialKey) {
        changeReminderInjected = true;
        injected.push(
          UserMessage.create({
            content: [
              TextBlock.create({
                text: "<system-reminder>\nInstalled Kimi plugins have changed since this session started. Start a new session for plugin system prompt and session-start updates to take full effect.\n</system-reminder>",
              }),
            ],
            triggersStep: false,
          }),
        );
      }

      if (injected.length > 0) {
        context.pending.push(...injected);
      }
      return next();
    });
  }
}

export { setupPluginAgent, setupPluginSession };
