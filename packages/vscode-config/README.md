```ts
type VscodeConfigTarget = "user" | "workspace";

const VscodeSettingsField: FieldKey<Config, Record<string, unknown>>; // VS Code 扁平设置在 Config 层中的字段

class VscodeConfigService {
  useDefaults(defaults: Record<string, unknown>): void; // 在当前 EffectScope 中注册默认值，随 Scope 自动移除
  snapshot(): ConfigurationSnapshot; // defaults / user / workspace 三层快照；user 层持久化
  get<T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined;
  set(key: string, value: unknown, target?: VscodeConfigTarget): void;
}
```
