import { existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { HookDefSchema, type HookDefConfig } from "@harness/kimi-external-hooks";
import { parseFrontmatter, stripFrontmatter } from "@harness/skills";
import {
  PLUGIN_NAME_REGEX,
  PLUGIN_SYSTEM_PROMPT_MAX_BYTES,
  type KimiPluginAgentEntry,
  type KimiPluginCommandEntry,
  type KimiPluginManifest,
  type KimiPluginMcpConfig,
} from "./types.ts";

function isWithin(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

async function resolvePluginSubpath(
  rootReal: string,
  rawPath: string,
  field: string,
): Promise<string> {
  if (!rawPath.startsWith("./")) {
    throw new Error(`${field} must be a relative path starting with "./": ${rawPath}`);
  }
  const targetReal = await realpath(resolve(rootReal, rawPath));
  if (!isWithin(rootReal, targetReal)) {
    throw new Error(`${field} escapes plugin root: ${rawPath}`);
  }
  return targetReal;
}

function asStringArray(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value;
  return undefined;
}

async function readCappedText(filePath: string, label: string): Promise<string> {
  const text = await readFile(filePath, "utf8");
  if (Buffer.byteLength(text, "utf8") > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
    throw new Error(`${label} exceeds ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES} bytes.`);
  }
  return text.trim();
}

async function collectMarkdownFiles(
  dir: string,
  baseDir: string,
  out: Array<{ name: string; path: string }>,
): Promise<void> {
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectMarkdownFiles(full, baseDir, out);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const rel = relative(baseDir, full).replaceAll("\\", "/").replace(/\.md$/, "");
      out.push({ name: rel, path: full });
    }
  }
}

async function parseCommands(
  rootReal: string,
  rawCommands: unknown,
): Promise<KimiPluginCommandEntry[]> {
  const specs = asStringArray(rawCommands);
  if (!specs?.length) return [];
  const files: Array<{ name: string; path: string }> = [];
  for (const spec of specs) {
    const resolved = await resolvePluginSubpath(rootReal, spec, "commands");
    const info = await stat(resolved);
    if (info.isDirectory()) {
      await collectMarkdownFiles(resolved, resolved, files);
    } else if (info.isFile() && resolved.endsWith(".md")) {
      files.push({ name: basename(resolved, ".md"), path: resolved });
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name));

  const commands: KimiPluginCommandEntry[] = [];
  for (const file of files) {
    const raw = await readFile(file.path, "utf8");
    const fm = parseFrontmatter(raw);
    const body = stripFrontmatter(raw).trim();
    const firstLine = body.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? "";
    commands.push({
      name: fm.name?.trim() || file.name,
      path: file.path,
      description:
        fm.description?.trim() || (firstLine ? firstLine.slice(0, 240) : "No description provided."),
      body,
    });
  }
  return commands;
}

async function parseAgents(rootReal: string, rawAgents: unknown): Promise<KimiPluginAgentEntry[]> {
  let dirs: string[] = [];
  const specs = asStringArray(rawAgents);
  if (specs) {
    for (const spec of specs) {
      const resolved = await resolvePluginSubpath(rootReal, spec, "agents");
      if ((await stat(resolved)).isDirectory()) dirs.push(resolved);
    }
  } else {
    const defaultDir = join(rootReal, "agents");
    if (existsSync(defaultDir) && (await stat(defaultDir)).isDirectory()) {
      dirs = [await realpath(defaultDir)];
    }
  }

  const agents: KimiPluginAgentEntry[] = [];
  for (const dir of dirs) {
    const files: Array<{ name: string; path: string }> = [];
    await collectMarkdownFiles(dir, dir, files);
    for (const file of files) {
      const raw = await readFile(file.path, "utf8");
      const fm = parseFrontmatter(raw);
      const body = stripFrontmatter(raw).trim();
      const name = fm.name?.trim() || file.name;
      const description = fm.description?.trim() || `Plugin subagent ${name}`;
      const tools = fm.tools
        ?.split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const disallowedTools = fm["disallowed-tools"]
        ?.split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      agents.push({
        name,
        description,
        whenToUse: fm["when-to-use"] || fm.when_to_use,
        tools: tools?.length ? tools : undefined,
        disallowedTools: disallowedTools?.length ? disallowedTools : undefined,
        roleInstructions: body,
      });
    }
  }
  return agents;
}

async function parseMcpServers(
  rootReal: string,
  rawServers: unknown,
): Promise<Record<string, KimiPluginMcpConfig>> {
  if (typeof rawServers !== "object" || rawServers === null || Array.isArray(rawServers)) {
    return {};
  }
  const result: Record<string, KimiPluginMcpConfig> = {};
  for (const [name, value] of Object.entries(rawServers)) {
    if (typeof value !== "object" || value === null) continue;
    const raw = value as Record<string, unknown>;
    if (typeof raw.command === "string") {
      const cmd = raw.command.trim();
      let resolvedCmd = cmd;
      if (cmd.startsWith("./")) {
        resolvedCmd = await resolvePluginSubpath(rootReal, cmd, `mcpServers.${name}.command`);
      } else if (cmd.includes("/") || cmd.includes("\\") || isAbsolute(cmd)) {
        continue;
      }
      const cwd =
        typeof raw.cwd === "string"
          ? await resolvePluginSubpath(rootReal, raw.cwd, `mcpServers.${name}.cwd`)
          : rootReal;
      const args = Array.isArray(raw.args)
        ? raw.args.filter((item): item is string => typeof item === "string")
        : undefined;
      const env =
        typeof raw.env === "object" && raw.env !== null && !Array.isArray(raw.env)
          ? Object.fromEntries(
              Object.entries(raw.env).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : undefined;
      result[name] = { transport: "stdio", command: resolvedCmd, args, cwd, env };
      continue;
    }
    if (typeof raw.url === "string") {
      const transport = raw.transport === "sse" || raw.type === "sse" ? "sse" : "http";
      const headers =
        typeof raw.headers === "object" && raw.headers !== null && !Array.isArray(raw.headers)
          ? Object.fromEntries(
              Object.entries(raw.headers).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : undefined;
      result[name] = { transport, url: raw.url, headers };
    }
  }
  return result;
}

function parseHooks(rawHooks: unknown): HookDefConfig[] {
  if (!Array.isArray(rawHooks)) return [];
  const hooks: HookDefConfig[] = [];
  for (const entry of rawHooks) {
    const parsed = HookDefSchema.safeParse(entry);
    if (parsed.success) hooks.push(parsed.data);
  }
  return hooks;
}

export async function findKimiManifestPath(pluginRoot: string): Promise<string | undefined> {
  const rootManifest = join(pluginRoot, "kimi.plugin.json");
  if (existsSync(rootManifest)) return rootManifest;
  const dirManifest = join(pluginRoot, ".kimi-plugin", "plugin.json");
  if (existsSync(dirManifest)) return dirManifest;
  return undefined;
}

export async function parseKimiPluginManifest(pluginRoot: string): Promise<KimiPluginManifest> {
  const rootReal = await realpath(pluginRoot);
  const manifestPath = await findKimiManifestPath(rootReal);
  if (!manifestPath) {
    throw new Error("Missing kimi.plugin.json or .kimi-plugin/plugin.json.");
  }

  const raw: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid Kimi plugin manifest.");
  }
  const data = raw as Record<string, unknown>;
  const name = typeof data.name === "string" ? data.name.trim() : "";
  if (!name || !PLUGIN_NAME_REGEX.test(name)) {
    throw new Error(`Invalid plugin name: "${name}".`);
  }
  const id = name.toLowerCase();
  const iface =
    typeof data.interface === "object" && data.interface !== null && !Array.isArray(data.interface)
      ? (data.interface as Record<string, unknown>)
      : undefined;
  const displayName =
    typeof iface?.displayName === "string" && iface.displayName.trim()
      ? iface.displayName.trim()
      : undefined;
  const version = typeof data.version === "string" && data.version.trim() ? data.version.trim() : "0.0.0";
  const description = typeof data.description === "string" ? data.description.trim() || undefined : undefined;

  const skillDirs: string[] = [];
  let rootSkillFile: string | undefined;
  const skillSpecs = asStringArray(data.skills);
  if (skillSpecs) {
    for (const spec of skillSpecs) {
      const resolved = await resolvePluginSubpath(rootReal, spec, "skills");
      if ((await stat(resolved)).isDirectory()) skillDirs.push(resolved);
    }
  } else {
    const fallback = join(rootReal, "SKILL.md");
    if (existsSync(fallback) && (await stat(fallback)).isFile()) {
      rootSkillFile = fallback;
    }
  }

  const promptParts: string[] = [];
  if (typeof data.systemPrompt === "string" && data.systemPrompt.trim()) {
    const inline = data.systemPrompt.trim();
    if (Buffer.byteLength(inline, "utf8") > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
      throw new Error(`systemPrompt exceeds ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES} bytes.`);
    }
    promptParts.push(inline);
  }
  if (typeof data.systemPromptPath === "string" && data.systemPromptPath.trim()) {
    const promptFile = await resolvePluginSubpath(
      rootReal,
      data.systemPromptPath.trim(),
      "systemPromptPath",
    );
    promptParts.push(await readCappedText(promptFile, "systemPromptPath"));
  }

  let sessionStartSkill: string | undefined;
  if (
    typeof data.sessionStart === "object" &&
    data.sessionStart !== null &&
    typeof (data.sessionStart as Record<string, unknown>).skill === "string"
  ) {
    const trimmed = ((data.sessionStart as Record<string, unknown>).skill as string).trim();
    if (trimmed) sessionStartSkill = trimmed;
  }

  const skillInstructions =
    typeof data.skillInstructions === "string" && data.skillInstructions.trim()
      ? data.skillInstructions.trim()
      : undefined;

  return {
    id,
    name,
    displayName,
    version,
    description,
    root: rootReal,
    skillDirs,
    rootSkillFile,
    skillInstructions,
    systemPrompt: promptParts.length ? promptParts.join("\n\n") : undefined,
    sessionStartSkill,
    commands: await parseCommands(rootReal, data.commands),
    agents: await parseAgents(rootReal, data.agents),
    mcpServers: await parseMcpServers(rootReal, data.mcpServers),
    hooks: parseHooks(data.hooks),
  };
}
