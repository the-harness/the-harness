import { vscodeCodiconAliases } from "@harness/vscode-contributions/codicon-aliases";
import codicon from "@iconify-json/codicon/icons.json" with { type: "json" };
import { defineConfig, presetIcons, presetWind3 } from "unocss";

const codiconCollection = {
  ...codicon,
  aliases: {
    ...codicon.aliases,
    ...vscodeCodiconAliases,
  },
};

export default defineConfig({
  presets: [
    presetWind3(),
    presetIcons({ scale: 1.05, collections: { codicon: () => codiconCollection } }),
  ],
  // Required for runtime-interpolated `i-codicon-${name}` classes (extensions, menus, quick input, tree, SCM).
  safelist: [
    ...Object.keys(codiconCollection.icons),
    ...Object.keys(codiconCollection.aliases),
  ].map((name) => `i-codicon-${name}`),
  shortcuts: {
    row: "flex items-center gap-2",
    muted: "text-[var(--muted)]",
    spacer: "flex-1 min-w-0",
  },
});
