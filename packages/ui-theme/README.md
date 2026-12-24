```ts
// @harness/ui-theme/tokens.css: Public Theme Tokens contract (--h-* CSS custom properties on :root and :root[data-theme="light"]).
// @harness/ui-theme/workbench.css: Workbench semantic token aliases (--bg, --fg, --sash-hover-border, etc.) and host base reset styles built on tokens.css.

type ThemePreference = "system" | "dark" | "light";
type ThemeKind = "dark" | "light";

class UiThemeService {
  readonly preference: Ref<ThemePreference>; // Persistent color scheme preference; system follows OS
  readonly theme: ComputedRef<ThemeKind>; // Current color scheme resolved from kind override, preference, and OS
  readonly name: Ref<string | undefined>; // Active contributed Monaco theme name, if any
  setKind(kind: ThemeKind | undefined): void; // Persisted base scheme from active appearance source; undefined falls back to preference and OS
  setName(name: string | undefined): void; // Set or clear active contributed Monaco theme name
}
```
