import { Config } from "@harness/config/configuration";
import { UiConfigService } from "@harness/config/ui";
import { optionalInject } from "@harness/di";
import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from "vue";
import { z } from "zod";

export type ThemePreference = "system" | "dark" | "light";
export type ThemeKind = "dark" | "light";

const themeSchema = z.enum(["system", "dark", "light"]);
const themeKindSchema = z.enum(["dark", "light"]);

export const ThemePreferenceField = Config.defineField(
  "harness:ui-theme:preference",
  themeSchema.default("system"),
);
export const ThemeKindField = Config.defineField(
  "harness:ui-theme:kind",
  themeKindSchema.optional(),
);

function useSystemTheme(): Ref<ThemeKind> {
  const media =
    typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
  const theme = ref<ThemeKind>(media?.matches === false ? "light" : "dark");
  if (!media) return theme;
  const update = (event: MediaQueryListEvent) => {
    theme.value = event.matches ? "dark" : "light";
  };
  media.addEventListener("change", update);
  onScopeDispose(() => media.removeEventListener("change", update));
  return theme;
}

export class UiThemeService {
  readonly preference: Ref<ThemePreference>;
  readonly theme: ComputedRef<ThemeKind>;
  readonly name: Ref<string | undefined> = ref(undefined);
  private readonly kindOverride: Ref<ThemeKind | undefined>;

  constructor() {
    const config = optionalInject(UiConfigService);
    const systemTheme = useSystemTheme();
    this.preference = config ? config.use(ThemePreferenceField) : ref<ThemePreference>("system");
    this.kindOverride = config ? config.use(ThemeKindField) : ref<ThemeKind | undefined>(undefined);
    this.theme = computed(
      () =>
        this.kindOverride.value ??
        (this.preference.value === "system" ? systemTheme.value : this.preference.value),
    );
  }

  setKind(kind: ThemeKind | undefined): void {
    this.kindOverride.value = kind;
  }

  setName(name: string | undefined): void {
    this.name.value = name;
  }
}
