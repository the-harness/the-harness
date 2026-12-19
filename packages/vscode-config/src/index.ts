import { inject, optionalInject } from "@harness/di";
import { Config, ConfigStages, createStorageConfigLayer, UiConfigService } from "@harness/ui-config";
import {
  overrides,
  resolveConfiguration,
  type ConfigurationSnapshot,
} from "@harness/ui-config/configuration";
import {
  EditorLanguageSettingsField,
  EditorOptionsField,
  DiffEditorOptionsField,
  FilesEolField,
  type EditorLanguageSettings,
} from "@harness/ui-editor/config";
import { UiStorageService } from "@harness/ui-storage";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  watchEffect,
  type ComputedRef,
} from "reactivity";
import { z } from "zod";

export type VscodeConfigTarget = "user" | "workspace";

export const VscodeSettingsField = Config.defineField(
  "harness:vscode-config:settings",
  z.record(z.string(), z.unknown()),
);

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

function useEditorLayer(
  config: UiConfigService,
  stage: symbol,
  read: () => Record<string, unknown> | undefined,
): void {
  const layer = new Config();
  watchEffect(
    () => {
      const values = read() ?? {};
      const languages: Record<string, EditorLanguageSettings> = {};
      for (const key of Object.keys(values).filter((key) => key.startsWith("[")))
        for (const [, language] of key.matchAll(/\[([^\]]+)\]/g))
          languages[language!] ??= editorLanguageSettings(overrides(values, language!));
      const eol = values["files.eol"];
      layer.set(EditorOptionsField, editorOptions(values));
      layer.set(DiffEditorOptionsField, diffOptions(values));
      layer.set(EditorLanguageSettingsField, languages);
      if (typeof eol === "string") layer.set(FilesEolField, eol);
      else layer.delete(FilesEolField);
    },
    { flush: "sync" },
  );
  config.useLayer(layer, stage);
}

export class VscodeConfigService {
  private readonly config = inject(UiConfigService);
  private readonly defaultLayers = shallowReactive(new Set<Config>());
  private readonly userLayer: Config;
  private readonly workspaceLayer = new Config();
  private readonly cachedSnapshot: ComputedRef<ConfigurationSnapshot>;

  constructor() {
    const storage = optionalInject(UiStorageService);
    this.userLayer = storage
      ? createStorageConfigLayer(storage, ["config", "user"], "core:vscode-config")
      : new Config();
    this.cachedSnapshot = computed(() => {
      const defaults: Record<string, unknown> = {};
      for (const layer of this.defaultLayers) {
        Object.assign(defaults, layer.get(VscodeSettingsField));
      }
      return {
        defaults,
        user: { ...this.userLayer.get(VscodeSettingsField) },
        workspace: { ...this.workspaceLayer.get(VscodeSettingsField) },
      };
    });
    this.config.useLayer(this.userLayer, ConfigStages.User);
    this.config.useLayer(this.workspaceLayer, ConfigStages.Workspace);
    useEditorLayer(this.config, ConfigStages.Defaults, () => this.snapshot().defaults);
    useEditorLayer(this.config, ConfigStages.User, () => this.userLayer.get(VscodeSettingsField));
    useEditorLayer(this.config, ConfigStages.Workspace, () =>
      this.workspaceLayer.get(VscodeSettingsField),
    );
  }

  useDefaults(defaults: Record<string, unknown>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useDefaults() requires an active EffectScope");
    }
    const layer = new Config();
    layer.set(VscodeSettingsField, { ...defaults });
    onScopeDispose(() => {
      this.defaultLayers.delete(layer);
    });
    this.defaultLayers.add(layer);
  }

  snapshot(): ConfigurationSnapshot {
    return this.cachedSnapshot.value;
  }

  get<T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined {
    const result = resolveConfiguration(this.snapshot(), key, languageId);
    return result === undefined ? defaultValue : (result as T);
  }

  set(key: string, value: unknown, target: VscodeConfigTarget = "user"): void {
    const layer = target === "workspace" ? this.workspaceLayer : this.userLayer;
    const next = { ...layer.get(VscodeSettingsField) };
    if (value === undefined) delete next[key];
    else next[key] = value;
    layer.set(VscodeSettingsField, next);
  }
}
