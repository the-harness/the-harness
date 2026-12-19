import { inject } from "@harness/di";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import { computed, onScopeDispose, ref, toRef, type ComputedRef, type Ref } from "vue";
import { z } from "zod";

export type ThemePreference = "system" | "dark" | "light";
export type ThemeKind = "dark" | "light";

const themeSchema = z.enum(["system", "dark", "light"]);
const themeKindSchema = z.enum(["dark", "light"]);
const legacyThemeSchema = z.object({ theme: themeSchema });

// Read legacy combined key directly to avoid colliding with UiPrimarySidebarService's storage.use("core:ui-workbench", ...) fields.
function readLegacyTheme(storage: UiStorageService): ThemePreference {
  const raw = storage.localStorage?.getItem(`${storage.prefix}:core:ui-workbench`) ?? null;
  if (raw === null) return "system";
  try {
    const parsed = legacyThemeSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data.theme;
  } catch {
    // Ignore malformed legacy storage.
  }
  return "system";
}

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
    const storage = inject(UiStorageService);
    const stored = storage.use(
      "core:ui-workbench:theme",
      {
        theme: themeSchema.default(readLegacyTheme(storage)),
        kind: themeKindSchema.optional(),
      },
      new CrossTabSync(),
    );
    const systemTheme = useSystemTheme();
    this.preference = toRef(stored, "theme");
    this.kindOverride = toRef(stored, "kind");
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
