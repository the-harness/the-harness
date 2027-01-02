import { CommandPalette } from "@harness/ui-quick-access";
import { createApp, h, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const open = ref(false);
const query = ref(">");
const invoked = ref("");
const commands = [
  { id: "new", title: "New conversation", shortcut: "⌘ N" },
  { id: "show", title: "Show Conversations", shortcut: "" },
  { id: "keys", title: "Preferences: Open Keyboard Shortcuts", shortcut: "⌘K ⌘S" },
].map(command => ({
  ...command,
  icon: "i-codicon-settings-gear",
  shortcut: { formatted: { value: command.shortcut } },
  run: () => { invoked.value = command.id; },
}));

createApp({
  setup() {
    return () => h("main", { style: "padding:24px" }, [
      h("button", { onClick: () => { query.value = ">"; open.value = true; } }, "Open palette"),
      h("output", { "aria-label": "Invoked command" }, invoked.value),
      h(CommandPalette, {
        modelValue: open.value,
        "onUpdate:modelValue": (value: boolean) => { open.value = value; },
        query: query.value,
        "onUpdate:query": (value: string) => { query.value = value; },
        commands,
      }),
    ]);
  },
}).mount("#app");
