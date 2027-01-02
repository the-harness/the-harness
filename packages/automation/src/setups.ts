import { watch } from "node:fs";
import { access, mkdir, readdir } from "node:fs/promises";
import { basename } from "node:path";
import { AllAccessCapabilities, useAccessGuard, useRequestAccess } from "@harness/access";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject, onServiceInit, optionalInject } from "@harness/di";
import type { OsFsPath } from "@harness/fs";
import { ModuleLoaderService } from "@harness/module-loader";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { onScopeDispose } from "reactivity";
import {
  AutomationAccessResource,
  AutomationManageCapability,
  AutomationReadCapability,
} from "./access.ts";
import { AutomationRpcContract, AutomationStateSyncContract } from "./contract.ts";
import { AutomationService } from "./service.ts";
import skillTemplate from "./SKILL.md?raw";
import type { AutomationDefinition } from "./types.ts";

function isAutomationDefinition(value: unknown): value is AutomationDefinition {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    typeof record.description === "string"
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useAutomationStateSyncHandlers = defineSetup(() => {
  const service = inject(AutomationService);
  const requestAccess = useRequestAccess();
  useAccessGuard(
    [
      AutomationStateSyncContract.endpoints.items.readRoute,
      AutomationStateSyncContract.endpoints.activeRuns.readRoute,
    ],
    () => true,
  );
  inject(StateSyncServerService).useHandlers(AutomationStateSyncContract, {
    items: ({ meta }) => {
      const access = requestAccess(meta);
      return access.can(AllAccessCapabilities.create())
        ? service.itemsHost
        : service.itemsHost.items.filter((item) =>
            access.can(
              AutomationReadCapability.create(),
              AutomationAccessResource.create({ automationId: item.id }),
            ),
          );
    },
    activeRuns: ({ meta }) => {
      const access = requestAccess(meta);
      return access.can(AllAccessCapabilities.create())
        ? service.activeRunsHost
        : service.activeRunsHost.items.filter((run) =>
            access.can(
              AutomationReadCapability.create(),
              AutomationAccessResource.create({ automationId: run.automationId }),
            ),
          );
    },
  });
});

export const useAutomationRpcHandlers = defineSetup(() => {
  const service = inject(AutomationService);
  const requestAccess = useRequestAccess();
  const { setEnabled, trigger, cancelRun, resetState, listRuns } = AutomationRpcContract.endpoints;
  useAccessGuard(
    [setEnabled.route, trigger.route, cancelRun.route, resetState.route, listRuns.route],
    () => true,
  );

  inject(RpcServerService).useHandlers(AutomationRpcContract, {
    setEnabled: (input, ctx) => {
      const { id, enabled } = setEnabled.input.parse(input);
      requestAccess(ctx.meta).assert(
        AutomationManageCapability.create(),
        AutomationAccessResource.create({ automationId: id }),
      );
      service.setEnabled(id, enabled);
    },
    trigger: (input, ctx) => {
      const { id, payload } = trigger.input.parse(input);
      requestAccess(ctx.meta).assert(
        AutomationManageCapability.create(),
        AutomationAccessResource.create({ automationId: id }),
      );
      return service.trigger(id, payload);
    },
    cancelRun: async (input, ctx) => {
      const { runId } = cancelRun.input.parse(input);
      const active = service.activeRunsHost.items.find((r) => r.id === runId);
      if (active) {
        requestAccess(ctx.meta).assert(
          AutomationManageCapability.create(),
          AutomationAccessResource.create({ automationId: active.automationId }),
        );
      }
      return service.cancelRun(runId);
    },
    resetState: (input, ctx) => {
      const { id } = resetState.input.parse(input);
      requestAccess(ctx.meta).assert(
        AutomationManageCapability.create(),
        AutomationAccessResource.create({ automationId: id }),
      );
      service.resetState(id);
    },
    listRuns: async (input, ctx) => {
      const query = listRuns.input.parse(input);
      const access = requestAccess(ctx.meta);
      if (query.automationId) {
        access.assert(
          AutomationReadCapability.create(),
          AutomationAccessResource.create({ automationId: query.automationId }),
        );
        return service.listRuns(query);
      }
      const runs = await service.listRuns(query);
      return runs.filter((run) =>
        access.can(
          AutomationReadCapability.create(),
          AutomationAccessResource.create({ automationId: run.automationId }),
        ),
      );
    },
  });
});

export function useAutomationModule(path: OsFsPath): void {
  const loader = inject(ModuleLoaderService);
  const service = inject(AutomationService);
  let disposed = false;
  let unregister: (() => void) | undefined;

  onScopeDispose(() => {
    disposed = true;
    unregister?.();
    unregister = undefined;
  });

  void loader.load<{ readonly default?: unknown }>(path).then(
    (mod) => {
      if (disposed) return;
      if (!isAutomationDefinition(mod?.default)) {
        const fallbackId = basename(path.path, path.path.endsWith(".mts") ? ".mts" : ".ts");
        unregister = service.registerLoadError(
          fallbackId,
          fallbackId,
          `Invalid default export in ${path.display}`,
        );
        return;
      }
      unregister = service.register(mod.default);
    },
    (error) => {
      if (disposed) return;
      const fallbackId = basename(path.path, path.path.endsWith(".mts") ? ".mts" : ".ts");
      unregister = service.registerLoadError(fallbackId, fallbackId, errorMessage(error));
    },
  );
}

export function useAutomationDirectory(dir: OsFsPath): void {
  const loader = inject(ModuleLoaderService);
  const service = inject(AutomationService);
  service.automationsDir = dir.path;
  const loaded = new Map<string, () => void>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const dirtyDirs = new Set<string>();
  const inFlight = new Map<string, Promise<void>>();
  let watcher: ReturnType<typeof watch> | undefined;
  let disposed = false;

  const isSourceFile = (name: string): boolean =>
    name.endsWith(".ts") || name.endsWith(".mts");

  const resolveEntryFile = async (dirName: string): Promise<string | undefined> => {
    for (const candidate of ["index.ts", "index.mts"]) {
      try {
        await access(dir.join(dirName, candidate).path);
        return candidate;
      } catch {
        // try next candidate
      }
    }
    return undefined;
  };

  const runSyncDir = async (dirName: string): Promise<void> => {
    if (disposed) return;
    loaded.get(dirName)?.();
    loaded.delete(dirName);

    const entryName = await resolveEntryFile(dirName);
    if (!entryName || disposed) return;

    const filePath = dir.join(dirName, entryName);
    try {
      const mod = await loader.load<{ readonly default?: unknown }>(filePath);
      if (disposed) return;
      if (!isAutomationDefinition(mod?.default)) {
        loaded.set(
          dirName,
          service.registerLoadError(
            dirName,
            dirName,
            `Module '${dirName}/${entryName}' must default-export defineAutomation({ id, name, description, ... })`,
          ),
        );
        return;
      }
      loaded.set(dirName, service.register(mod.default));
    } catch (error) {
      if (disposed) return;
      const err = error as { code?: string; cause?: { code?: string } };
      if (err?.code === "ENOENT" || err?.cause?.code === "ENOENT") return;
      loaded.set(dirName, service.registerLoadError(dirName, dirName, errorMessage(error)));
    }
  };

  const syncDir = (dirName: string): Promise<void> => {
    const prev = inFlight.get(dirName) ?? Promise.resolve();
    const next = prev.then(() => runSyncDir(dirName));
    inFlight.set(dirName, next);
    return next.finally(() => {
      if (inFlight.get(dirName) === next) inFlight.delete(dirName);
    });
  };

  const flushReload = async (): Promise<void> => {
    if (disposed) return;
    for (const [dirName, timer] of pendingTimers) {
      clearTimeout(timer);
      dirtyDirs.add(dirName);
    }
    pendingTimers.clear();

    const entries = await readdir(dir.path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && !loaded.has(entry.name)) {
        dirtyDirs.add(entry.name);
      }
    }

    const targets = [...dirtyDirs];
    dirtyDirs.clear();
    await Promise.all([
      ...targets.map((dirName) => syncDir(dirName)),
      ...inFlight.values(),
    ]);
  };

  const unregisterReloader = service.registerDirectoryReloader(flushReload);

  onScopeDispose(() => {
    disposed = true;
    unregisterReloader();
    watcher?.close();
    watcher = undefined;
    for (const timer of pendingTimers.values()) clearTimeout(timer);
    pendingTimers.clear();
    dirtyDirs.clear();
    for (const stop of loaded.values()) stop();
    loaded.clear();
  });

  onServiceInit(async () => {
    try {
      await mkdir(dir.path, { recursive: true });
      const entries = await readdir(dir.path, { withFileTypes: true });
      for (const entry of entries) {
        if (disposed) return;
        if (entry.isDirectory() && !entry.name.startsWith(".")) {
          await syncDir(entry.name);
        }
      }
      if (disposed) return;
      watcher = watch(dir.path, { recursive: true }, (_eventType, filename) => {
        if (disposed || typeof filename !== "string") return;
        const parts = filename.split(/[/\\]/).filter(Boolean);
        if (parts.length < 2) return;
        const dirName = parts[0]!;
        if (dirName.startsWith(".") || parts.includes("logs")) return;
        const fileName = parts.at(-1)!;
        if (!isSourceFile(fileName)) return;

        dirtyDirs.add(dirName);
        const prev = pendingTimers.get(dirName);
        if (prev !== undefined) clearTimeout(prev);
        pendingTimers.set(
          dirName,
          setTimeout(() => {
            pendingTimers.delete(dirName);
            dirtyDirs.delete(dirName);
            void syncDir(dirName);
          }, 150),
        );
      });
    } catch (error) {
      console.error("[automation] Failed to initialize automation directory:", error);
    }
  });
}

export const useAutomationSkill = defineSetup(
  (options?: { readonly automationsDir?: string }) => {
    const dir = options?.automationsDir ?? "<AUTOMATIONS_DIR>";
    const content = skillTemplate.replaceAll("{{AUTOMATIONS_DIR}}", dir);
    optionalInject(BuiltinSkillsService)?.useSkill("automation", { "SKILL.md": content });
  },
);
