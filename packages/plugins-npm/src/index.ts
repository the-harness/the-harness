import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { defineSetup, inject } from "@harness/di";
import {
  PluginService,
  pluginNamePattern,
  readPluginPackage,
  type PluginPackage,
} from "@harness/plugins";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed, shallowReactive } from "reactivity";
import { gt, valid } from "semver";
import { NpmPluginSource, NpmPluginsRpc, NpmPluginsStateSync } from "./types.ts";

export interface NpmPluginSourceOptions {
  readonly directory: string;
}

type NpmPackage = PluginPackage<NpmPluginSource>;

const selectorPattern = /^[a-zA-Z0-9][a-zA-Z0-9.+-]*$/;
const installPrefix = "package-";
const exec = promisify(execFile);

async function npm(cwd: string, args: string[]): Promise<string> {
  try {
    // Every npm argument is a fixed flag or a validated package name, tag or version.
    const [command, commandArgs] = process.platform === "win32"
      ? [process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "npm", ...args]]
      : ["npm", args];
    const { stdout } = await exec(command, commandArgs, {
      cwd,
      timeout: 120_000,
      maxBuffer: 2_000_000,
    });
    return stdout;
  } catch (error) {
    const result = error as { code?: unknown; stderr?: string };
    if (result.code === "ENOENT") throw new Error("npm was not found on the Harness host.");
    throw new Error(result.stderr?.trim().slice(0, 1600) || "npm could not complete the operation.");
  }
}

function parseSpec(spec: string): { name: string; selector: string } {
  const text = typeof spec === "string" && spec.length <= 256 ? spec.trim() : "";
  const at = text.indexOf("@", 1);
  const name = at < 0 ? text : text.slice(0, at);
  const selector = at < 0 ? "latest" : text.slice(at + 1);
  if (!pluginNamePattern.test(name) || !selectorPattern.test(selector)) {
    throw new Error("Enter an npm package name, optionally followed by a version or tag.");
  }
  return { name, selector };
}

async function install(directory: string, source: NpmPluginSource, version?: string): Promise<NpmPackage> {
  const { name, selector } = parseSpec(source.spec);
  await mkdir(directory, { recursive: true });
  const installDir = await mkdtemp(join(directory, installPrefix));
  try {
    await writeFile(join(installDir, "package.json"), '{"private":true}');
    await npm(installDir, [
      "install", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev",
      "--no-package-lock", "--", `${name}@${version ?? selector}`,
    ]);
    const installed = await readPluginPackage(join(installDir, "node_modules", name), source);
    if (installed.id !== name) throw new Error(`Expected npm package ${name}, found ${installed.id}.`);
    return installed;
  } catch (error) {
    await rm(installDir, { recursive: true, force: true });
    throw error;
  }
}

async function remove(directory: string, pkg: NpmPackage): Promise<void> {
  const base = await realpath(directory);
  const path = relative(base, pkg.root);
  const [installDir] = path.split(sep);
  if (isAbsolute(path) || !installDir?.startsWith(installPrefix)) return;
  await rm(join(base, installDir), { recursive: true, force: true });
}

function selector(source: NpmPluginSource): string | undefined {
  const { selector } = parseSpec(source.spec);
  return valid(selector) ? undefined : selector;
}

export const useNpmPluginSource = defineSetup(({ directory }: NpmPluginSourceOptions) => {
  const service = inject(PluginService);
  // Keyed by plugin id; an entry only applies while the plugin is still at the version it was checked from.
  const checked = shallowReactive(new Map<string, { readonly from: string; readonly version: string }>());
  const updates = new SyncedValueHost(computed(() => Object.fromEntries(service.plugins.value.flatMap(({ id, version }) => {
    const entry = checked.get(id);
    return entry?.from === version ? [[id, entry.version]] : [];
  }))));

  service.useProvider<NpmPluginSource>({
    source: NpmPluginSource,
    install: (source) => install(directory, source),
    remove: (pkg) => remove(directory, pkg),
  });

  async function checkUpdates(): Promise<void> {
    const outcomes = await Promise.allSettled(service.plugins.value.map(async ({ id, source, version: from }) => {
      if (!(source instanceof NpmPluginSource)) return;
      const tag = selector(source);
      if (!tag) return;
      const output = await npm(directory, ["view", `${parseSpec(source.spec).name}@${tag}`, "version", "--json", "--prefer-online"]);
      const version: unknown = JSON.parse(output);
      if (typeof version === "string" && valid(version) && gt(version, from)) {
        checked.set(id, { from, version });
      } else {
        checked.delete(id);
      }
    }));
    const failed = outcomes.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  async function update(id: string, version: string): Promise<void> {
    const target = valid(version);
    if (!target) throw new Error("Enter an exact npm version.");
    await service.replace(id, async (pkg) => {
      if (!(pkg.source instanceof NpmPluginSource) || !selector(pkg.source)) {
        throw new Error("Only npm plugins tracking a tag can be updated.");
      }
      if (!gt(target, pkg.version)) throw new Error("Select a newer plugin version.");
      return install(directory, pkg.source, target);
    });
  }

  const endpoints = NpmPluginsRpc.endpoints;
  inject(RpcServerService).useHandlers(NpmPluginsRpc, {
    checkUpdates: () => checkUpdates(),
    update: (input) => {
      const { id, version } = endpoints.update.input.parse(input);
      return update(id, version);
    },
  });
  inject(StateSyncServerService).useHandlers(NpmPluginsStateSync, { updates: () => updates });
});

export * from "./types.ts";
