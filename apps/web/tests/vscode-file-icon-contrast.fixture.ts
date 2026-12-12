import { createExtensionContributions } from "@harness/vscode-contributions";
import { TreeView } from "@harness/ui-tree-view";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const definitions = {
  usesCurrentColor: true,
  file: "file",
  iconDefinitions: { file: { iconPath: "file.svg" } },
};
const theme = await createExtensionContributions([{
  id: "fixture.file-icons",
  contributes: { iconThemes: [{ id: "test-file-icons", label: "Fixture file icons", path: "icons.json" }] },
  resources: {
    "icons.json": { contents: JSON.stringify(definitions), encoding: "utf8", mimeType: "application/json" },
    "file.svg": {
      contents: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M3 1h7l3 3v11H3z"/></svg>',
      encoding: "utf8",
      mimeType: "image/svg+xml",
    },
  },
  errors: [],
}], { iconTheme: "test-file-icons" });

createApp({
  render: () => h("main", { style: "margin:24px;width:320px;padding:12px;border:1px solid var(--border)" }, [
    h("h1", "Explorer"),
    h(TreeView, {
      ariaLabel: "Explorer files",
      height: 42,
      nodes: [{ id: "notes", label: "notes.txt", icon: theme.getFileIconClass("notes.txt") }],
    }),
  ]),
}).mount("#app");
