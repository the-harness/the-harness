import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiKeybindingsService, type KeybindingHandle } from "@harness/ui-keybindings";
import { KeybindingsEditor, KeybindingsSettingsSection } from "@harness/ui-keybindings/ui";
import { UiSettingsService } from "@harness/ui-settings";
import { UiStorageService } from "@harness/ui-storage";
import { createApp, effectScope, h, reactive, ref, type EffectScope } from "vue";
import "../src/style.css";

const scope = createRootScope();
scope.provideAll([UiStorageService, UiSettingsService, UiKeybindingsService]);

const keybindings = scope.get(UiKeybindingsService);

const log = ref<string[]>([]);
const isDirty = ref(true);
const panelState = reactive({ enabled: true });
const showPanel = ref(true);

const outerEl = ref<HTMLElement>();
const innerEl = ref<HTMLElement>();
const tabAEl = ref<HTMLElement>();
const tabBEl = ref<HTMLElement>();
const dialogEl = ref<HTMLElement>();
const inputEl = ref<HTMLInputElement>();

let shortcuts!: {
  save: KeybindingHandle;
};

scope.setup(() => {
  const editor = keybindings.use(
    "editor",
    {
      save: {
        label: "Save",
        key: "mod+s",
      },
      chordAction: {
        label: "Chord Action",
        key: "mod+k mod+c",
        run: () => {
          log.value.push("chord:executed");
        },
      },
      unmodifiedNav: {
        label: "Next Item",
        key: "j",
        when: () => panelState.enabled,
        run: () => {
          log.value.push("nav:next");
        },
      },
      passthrough: {
        label: "Outer Action",
        key: "mod+e",
        target: outerEl,
        run: () => {
          log.value.push("outer:e");
        },
      },
    },
    { category: "Editor" },
  );

  editor.save.use({
    target: tabAEl,
    when: isDirty,
    run: () => {
      log.value.push("save:tabA");
    },
  });

  editor.save.use({
    target: tabBEl,
    run: () => {
      log.value.push("save:tabB");
    },
  });

  // Inner target overrides outer target; returning false passes through to outer.
  keybindings.use({
    key: "mod+e",
    target: innerEl,
    when: () => panelState.enabled,
    run: () => {
      if (!isDirty.value) return false;
      log.value.push("inner:e");
    },
  });

  // Anonymous local shortcut: must not appear in Settings UI.
  keybindings.use({
    key: "Escape",
    target: dialogEl,
    run: () => {
      log.value.push("dialog:escape");
    },
  });

  shortcuts = editor;
});

let dynamicScope: EffectScope | undefined;
function mountDynamicScope() {
  dynamicScope?.stop();
  dynamicScope = effectScope();
  dynamicScope.run(() => {
    keybindings.use("dynamic", {
      ping: {
        label: "Dynamic Ping",
        key: "mod+;",
        run: () => {
          log.value.push("dynamic:ping");
        },
      },
    });
  });
}
mountDynamicScope();

createApp({
  setup() {
    provideScope(scope);
    return () =>
      h("main", { style: "padding: 16px; display: grid; gap: 12px;" }, [
        h("div", { "data-testid": "log" }, log.value.join(",")),
        h("div", { "data-testid": "pending-chord" }, keybindings.pendingChord.value ?? ""),
        h("div", { "data-testid": "save-formatted" }, shortcuts.save.formatted.value),
        h("div", { "data-testid": "save-aria" }, shortcuts.save.ariaKeyshortcuts.value),
        h("div", { style: "display: flex; gap: 8px;" }, [
          h(
            "button",
            {
              "data-testid": "toggle-dirty",
              onClick: () => {
                isDirty.value = !isDirty.value;
              },
            },
            `dirty:${isDirty.value}`,
          ),
          h(
            "button",
            {
              "data-testid": "toggle-panel-enabled",
              onClick: () => {
                panelState.enabled = !panelState.enabled;
              },
            },
            `panel:${panelState.enabled}`,
          ),
          h(
            "button",
            {
              "data-testid": "dispose-dynamic",
              onClick: () => {
                dynamicScope?.stop();
                dynamicScope = undefined;
                showPanel.value = false;
              },
            },
            "Dispose dynamic",
          ),
          h(
            "button",
            {
              "data-testid": "clear-log",
              onClick: () => {
                log.value = [];
              },
            },
            "Clear log",
          ),
        ]),
        h("div", { ref: outerEl, tabindex: 0, "data-testid": "outer" }, [
          "Outer",
          h("div", { ref: innerEl, tabindex: 0, "data-testid": "inner" }, "Inner"),
        ]),
        h("div", { ref: tabAEl, tabindex: 0, "data-testid": "tab-a" }, "Tab A"),
        h("div", { ref: tabBEl, tabindex: 0, "data-testid": "tab-b" }, "Tab B"),
        h("div", { ref: dialogEl, tabindex: 0, "data-testid": "dialog" }, "Dialog"),
        h("input", { ref: inputEl, "data-testid": "text-input", placeholder: "Type here" }),
        h("section", { "data-testid": "settings" }, [h(KeybindingsSettingsSection)]),
      ]);
  },
}).mount("#app");
