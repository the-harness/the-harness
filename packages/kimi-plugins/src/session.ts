import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { ChatSession } from "@harness/chat-session";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import {
  KimiExternalHooksService,
  useKimiExternalHooks,
  type ExternalHookDef,
} from "@harness/kimi-external-hooks";
import { MessageMeta, SystemMessage, TextBlock, UserMessage } from "@harness/llm";
import { McpService, type McpServerConfig } from "@harness/mcp";
import { SessionManager } from "@harness/session-manager";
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

function collectPluginSkillRoots(plugins: readonly KimiPluginManifest[]): SkillRoot[] {
  const roots: SkillRoot[] = [];
  for (const manifest of plugins) {
    const source = KimiPluginSkillSource.create({
      pluginId: manifest.id,
      skillInstructions: manifest.skillInstructions,
    });
    for (const directory of manifest.skillDirs) roots.push({ directory, source });
    if (manifest.rootSkillFile) roots.push({ directory: manifest.root, source });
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
  const chat = optionalInject(ChatSession);
  const skills = optionalInject(SkillsService);
  const slashCommands = optionalInject(SlashCommandRegistry);
  const mcp = optionalInject(McpService);
  const externalHooks = optionalInject(KimiExternalHooksService);

  const initialPlugins = registry.plugins.value;
  const initialSections = collectSystemPromptSections(initialPlugins);
  const initialSessionStarts = initialPlugins
    .filter((plugin) => plugin.sessionStartSkill)
    .map((plugin) => ({ pluginId: plugin.id, skillName: plugin.sessionStartSkill! }));
  const initialKey = snapshotKey(initialPlugins);

  let sessionStartInjected = false;
  let changeReminderInjected = false;

  if (skills !== undefined) {
    skills.hooks.roots.use(
      (_, next) => [...collectPluginSkillRoots(registry.plugins.value), ...next()],
      { after: skills.anchors.project },
    );
  }

  if (slashCommands !== undefined) {
    slashCommands.hooks.collect.use((_, next) => {
      const pluginCommands = registry.plugins.value.flatMap((manifest) =>
        manifest.commands.map((command) =>
          Object.assign(new BuiltinSlashCommand(), {
            name: `${manifest.id}:${command.name}`,
            description: command.description,
            execute: (message: { readonly args?: string }) =>
              UserMessage.create({
                content: [
                  TextBlock.create({ text: expandCommandBody(command.body, message.args ?? "") }),
                ],
              }),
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

  const setupAgent = (): void => {
    useKimiExternalHooks();
    const loop = optionalInject(AgentLoop);
    const context = optionalInject(Context);

    if (context !== undefined && initialSections.length > 0) {
      context.hooks.batch.use((messages, next) => {
        if (context.batchCount !== 0) return next(messages);
        const section = SystemMessage.create({
          sectionId: PLUGIN_PROMPT_SECTION_ID,
          content: [TextBlock.create({ text: `# Plugin Instructions\n\n${initialSections}` })],
          meta: new MessageMeta().set(SupplementaryField, true),
        });
        return next([section, ...messages]);
      });
    }

    if (loop !== undefined && context !== undefined) {
      loop.hooks.transformContext.use(async (input, next) => {
        const payload = await next(input);
        const messages = [...payload.messages];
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
                meta: new MessageMeta().set(SupplementaryField, true),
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
              meta: new MessageMeta().set(SupplementaryField, true),
            }),
          );
        }

        if (injected.length === 0) return payload;
        context.pending.push(...injected);
        messages.push(...injected);
        return { ...payload, messages };
      });
    }
  };

  if (chat !== undefined) {
    chat.hooks.setupAgent.use((_, next) => {
      setupAgent();
      next();
    });
  } else {
    setupAgent();
  }
}

export function useKimiPluginContributions(): void {
  const registry = inject(KimiPluginRegistry);
  inject(SessionManager).useSessionSetup(() => {
    setupPluginSession(registry);
  });
}
