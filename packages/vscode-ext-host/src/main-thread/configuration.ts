import type { VscodeConfigTarget, VscodeConfigView } from "@harness/vscode-config";
import { overrides, readValue } from "@harness/config/configuration";

export interface ConfigurationUpdateScope {
  readonly languageId: string;
  readonly overrideInLanguage?: boolean;
}

const updateChains = new WeakMap<object, Map<string, Promise<void>>>();

function enqueueConfigUpdate(
  owner: object,
  queueKey: string,
  task: () => Promise<void>,
): Promise<void> {
  let queues = updateChains.get(owner);
  if (!queues) {
    queues = new Map();
    updateChains.set(owner, queues);
  }
  const previous = queues.get(queueKey) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.catch(() => {});
  queues.set(queueKey, settled);
  void settled.finally(() => {
    if (queues?.get(queueKey) === settled) {
      queues.delete(queueKey);
    }
  });
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutSetting(settings: Record<string, unknown>, key: string): Record<string, unknown> {
  let changed = false;
  const entries: [string, unknown][] = [];
  for (const [name, value] of Object.entries(settings)) {
    if (name === key || name.startsWith(`${key}.`)) {
      changed = true;
      continue;
    }
    const prefix = `${name}.`;
    if (key.startsWith(prefix) && isRecord(value)) {
      const next = withoutSetting(value, key.slice(prefix.length));
      if (next !== value) {
        changed = true;
        if (Object.keys(next).length) entries.push([name, next]);
        continue;
      }
    }
    entries.push([name, value]);
  }
  return changed ? Object.fromEntries(entries) : settings;
}

export function updateConfiguration(
  config: Pick<VscodeConfigView, "snapshot" | "set">,
  key: string,
  value: unknown,
  target: VscodeConfigTarget,
  scope?: ConfigurationUpdateScope,
): Promise<void> {
  if (!scope || scope.overrideInLanguage === false) {
    return config.set(key, value, target);
  }
  const { languageId } = scope;
  if (!languageId || languageId.includes("[") || languageId.includes("]")) {
    return Promise.reject(new TypeError("Invalid configuration language ID"));
  }
  const overrideKey = `[${languageId}]`;
  return enqueueConfigUpdate(config, `${target}:${overrideKey}`, async () => {
    const layer = config.snapshot.value[target] ?? {};
    if (
      scope.overrideInLanguage === undefined &&
      readValue(overrides(layer, languageId), key) === undefined
    ) {
      await config.set(key, value, target);
      return;
    }

    const existing = layer[overrideKey];
    if (value !== undefined) {
      await config.set(overrideKey, { ...(isRecord(existing) ? existing : {}), [key]: value }, target);
    } else if (isRecord(existing)) {
      const next = withoutSetting(existing, key);
      if (next !== existing) {
        await config.set(overrideKey, Object.keys(next).length ? next : undefined, target);
      }
    }
  });
}
