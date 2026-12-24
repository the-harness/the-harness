import {
  overrides,
  resolveConfiguration,
  type ConfigurationSnapshot,
} from "@harness/config/configuration";
import { UiConfigService } from "@harness/config/ui";
import { inject, optionalInject } from "@harness/di";
import type { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import {
  DiffEditorOptionsField,
  EditorLanguageSettingsField,
  EditorOptionsField,
  FilesEolField,
  type EditorLanguageSettings,
} from "@harness/ui-editor/config";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  watchEffect,
  type ComputedRef,
} from "reactivity";

export type VscodeConfigTarget = "user" | "harness" | "workspace";

export interface WorkspaceSettings {
  readonly values: ReadonlyMap<string, unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export interface VscodeConfigView {
  readonly snapshot: ComputedRef<ConfigurationSnapshot>;
  get<T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined;
  set(key: string, value: unknown, target?: VscodeConfigTarget): Promise<void>;
}

function mapToRecord(map: ReadonlyMap<string, unknown> | undefined): Record<string, unknown> {
  if (!map || map.size === 0) return {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of map) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function editorOptions(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([key]) => key.startsWith("editor."))
      .map(([key, value]) => [key.slice("editor.".length), value]),
  );
}

function diffOptions(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([key]) => key.startsWith("diffEditor."))
      .map(([key, value]) => [key.slice("diffEditor.".length), value]),
  );
}

function editorLanguageSettings(values: Record<string, unknown>): EditorLanguageSettings {
  const eol = values["files.eol"];
  return {
    options: editorOptions(values),
    diffOptions: diffOptions(values),
    eol: typeof eol === "string" ? eol : undefined,
  };
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    if (
      !deepEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      )
    ) {
      return false;
    }
  }
  return true;
}

function useEditorLayer(
  config: UiConfigService,
  stage: "defaults" | "user" | "harness" | "workspace",
  read: () => Record<string, unknown>,
): void {
  const layer = shallowReactive(new Map<string, unknown>());
  let prevEditor: Record<string, unknown> | undefined;
  let prevDiff: Record<string, unknown> | undefined;
  let prevLanguages: Record<string, EditorLanguageSettings> | undefined;
  let prevEol: string | undefined;

  watchEffect(
    () => {
      const values = read();
      const languages: Record<string, EditorLanguageSettings> = {};
      for (const key of Object.keys(values)) {
        if (!key.startsWith("[")) continue;
        for (const [, language] of key.matchAll(/\[([^\]]+)\]/g)) {
          languages[language!] ??= editorLanguageSettings(overrides(values, language!));
        }
      }
      const nextEditor = editorOptions(values);
      const nextDiff = diffOptions(values);
      const nextEol = typeof values["files.eol"] === "string" ? values["files.eol"] : undefined;

      if (!prevEditor || !deepEqual(prevEditor, nextEditor)) {
        prevEditor = nextEditor;
        layer.set(EditorOptionsField.name, nextEditor);
      }
      if (!prevDiff || !deepEqual(prevDiff, nextDiff)) {
        prevDiff = nextDiff;
        layer.set(DiffEditorOptionsField.name, nextDiff);
      }
      if (!prevLanguages || !deepEqual(prevLanguages, languages)) {
        prevLanguages = languages;
        layer.set(EditorLanguageSettingsField.name, languages);
      }
      if (prevEol !== nextEol) {
        prevEol = nextEol;
        if (nextEol !== undefined) layer.set(FilesEolField.name, nextEol);
        else layer.delete(FilesEolField.name);
      }
    },
    { flush: "sync" },
  );
  const readonlyLayer: ReadonlyMap<string, unknown> = {
    get size() {
      return layer.size;
    },
    get: (key) => layer.get(key),
    has: (key) => layer.has(key),
    forEach: (cb, thisArg) => layer.forEach(cb, thisArg),
    entries: () => layer.entries(),
    keys: () => layer.keys(),
    values: () => layer.values(),
    [Symbol.iterator]: () => layer[Symbol.iterator](),
  };
  config.useLayer(stage, readonlyLayer);
}

export class VscodeConfigService implements VscodeConfigView {
  private readonly config = inject(UiConfigService);
  private readonly workspace = optionalInject(UiWorkspaceManagerService);
  private readonly defaultLayers = shallowReactive<Record<string, unknown>[]>([]);
  private readonly fallbackUser = shallowReactive(new Map<string, unknown>());
  private readonly userMap = shallowRef<Map<string, unknown>>();
  private readonly harnessMaps = shallowReactive(new Map<string, Map<string, unknown>>());
  private readonly fallbackHarness = shallowReactive(new Map<string, unknown>());
  private readonly workspaceStores = shallowReactive(new Map<string, WorkspaceSettings>());
  private readonly fallbackWorkspace = shallowReactive(new Map<string, unknown>());
  private readonly defaultsRecord: ComputedRef<Record<string, unknown>>;
  private readonly userRecord: ComputedRef<Record<string, unknown>>;
  readonly snapshot: ComputedRef<ConfigurationSnapshot>;

  constructor() {
    this.defaultsRecord = computed(() => {
      const defaults: Record<string, unknown> = {};
      for (const layer of this.defaultLayers) {
        Object.assign(defaults, layer);
      }
      return defaults;
    });
    this.userRecord = computed(() => mapToRecord(this.activeUserMap()));
    const activeHarnessRecord = computed(() => {
      const root = this.activeRoot();
      const map = (root ? this.harnessMaps.get(root.harnessId) : undefined) ?? this.fallbackHarness;
      return mapToRecord(map);
    });
    const activeWorkspaceRecord = computed(() => {
      const root = this.activeRoot();
      if (root) {
        const store = this.workspaceStores.get(root.key);
        if (store) return mapToRecord(store.values);
      }
      return mapToRecord(this.fallbackWorkspace);
    });

    this.snapshot = computed(() => ({
      defaults: this.defaultsRecord.value,
      user: this.userRecord.value,
      harness: activeHarnessRecord.value,
      workspace: activeWorkspaceRecord.value,
    }));

    useEditorLayer(this.config, "defaults", () => this.defaultsRecord.value);
    useEditorLayer(this.config, "user", () => this.userRecord.value);
    useEditorLayer(this.config, "harness", () => activeHarnessRecord.value);
    useEditorLayer(this.config, "workspace", () => activeWorkspaceRecord.value);
  }

  private activeUserMap(): Map<string, unknown> {
    return this.userMap.value ?? this.fallbackUser;
  }

  private activeRoot(): OsFsPath | undefined {
    return this.workspace?.activeRoots.value[0];
  }

  useDefaults(defaults: Record<string, unknown>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useDefaults() requires an active EffectScope");
    }
    const entry = { ...defaults };
    onScopeDispose(() => {
      const index = this.defaultLayers.indexOf(entry);
      if (index !== -1) this.defaultLayers.splice(index, 1);
    });
    this.defaultLayers.push(entry);
  }

  useUser(values: Map<string, unknown>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useUser() requires an active EffectScope");
    }
    this.userMap.value = values;
    onScopeDispose(() => {
      if (this.userMap.value === values) {
        this.userMap.value = undefined;
      }
    });
  }

  useHarness(harnessId: HarnessId, values: Map<string, unknown>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useHarness() requires an active EffectScope");
    }
    this.harnessMaps.set(harnessId, values);
    onScopeDispose(() => {
      if (this.harnessMaps.get(harnessId) === values) {
        this.harnessMaps.delete(harnessId);
      }
    });
  }

  useWorkspace(root: OsFsPath, settings: WorkspaceSettings): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useWorkspace() requires an active EffectScope");
    }
    const key = root.key;
    this.workspaceStores.set(key, settings);
    onScopeDispose(() => {
      if (this.workspaceStores.get(key) === settings) {
        this.workspaceStores.delete(key);
      }
    });
  }

  forWorkspace(root: OsFsPath): VscodeConfigView {
    const viewSnapshot = computed<ConfigurationSnapshot>(() => ({
      defaults: this.defaultsRecord.value,
      user: this.userRecord.value,
      harness: mapToRecord(this.harnessMaps.get(root.harnessId) ?? this.fallbackHarness),
      workspace: mapToRecord(this.workspaceStores.get(root.key)?.values ?? this.fallbackWorkspace),
    }));
    return {
      snapshot: viewSnapshot,
      get: <T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined => {
        const result = resolveConfiguration(viewSnapshot.value, key, languageId);
        return result === undefined ? defaultValue : (result as T);
      },
      set: (key: string, value: unknown, target: VscodeConfigTarget = "user"): Promise<void> =>
        this.writeForRoot(root, key, value, target),
    };
  }

  get<T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined {
    const result = resolveConfiguration(this.snapshot.value, key, languageId);
    return result === undefined ? defaultValue : (result as T);
  }

  set(key: string, value: unknown, target: VscodeConfigTarget = "user"): Promise<void> {
    return this.writeForRoot(this.activeRoot(), key, value, target);
  }

  private async writeForRoot(
    root: OsFsPath | undefined,
    key: string,
    value: unknown,
    target: VscodeConfigTarget,
  ): Promise<void> {
    if (target === "user") {
      const map = this.activeUserMap();
      if (value === undefined) map.delete(key);
      else map.set(key, value);
      return;
    }
    if (target === "harness") {
      const map = (root ? this.harnessMaps.get(root.harnessId) : undefined) ?? this.fallbackHarness;
      if (value === undefined) map.delete(key);
      else map.set(key, value);
      return;
    }
    if (root) {
      const store = this.workspaceStores.get(root.key);
      if (store) {
        await store.set(key, value);
        return;
      }
    }
    if (this.workspace && !root) {
      throw new Error("Unable to write into workspace settings because no workspace is opened.");
    }
    if (value === undefined) this.fallbackWorkspace.delete(key);
    else this.fallbackWorkspace.set(key, value);
  }
}
