```ts
type VscodeConfigTarget = "user" | "workspace";

const VscodeSettingsField: FieldKey<Config, Record<string, unknown>>; // Field in Config layer for flat VS Code settings

class VscodeConfigService {
  useDefaults(defaults: Record<string, unknown>): void; // Register defaults in current EffectScope; auto-removed with Scope
  snapshot(): ConfigurationSnapshot; // Three-layer snapshot (defaults / user / workspace); user layer is persisted
  get<T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined;
  set(key: string, value: unknown, target?: VscodeConfigTarget): void;
}
```
