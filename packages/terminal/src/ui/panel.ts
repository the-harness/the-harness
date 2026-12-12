import { defineComponent, h, shallowRef } from "vue";
import { TerminalPanel } from "./index.ts";

export function createTerminalPanelContribution() {
  const panel = shallowRef<InstanceType<typeof TerminalPanel> | null>(null);
  let newTerminalButton: HTMLButtonElement | null = null;
  return {
    id: "harness.terminal",
    panels: [
      {
        id: "terminal",
        title: "Terminal",
        icon: "i-codicon-terminal",
        component: defineComponent({
          setup() {
            const initialFocus = document.activeElement;
            return () =>
              h(TerminalPanel, {
                ref: panel,
                initialFocus,
                onEmptyFocus: () => newTerminalButton?.focus(),
              });
          },
        }),
        location: "below" as const,
        presentation: "view" as const,
        get titleActions() {
          if (!panel.value) return [];
          return [
            {
              id: "new-terminal",
              title: "New Terminal",
              icon: "i-codicon-add",
              run: panel.value.createTerminal,
              buttonRef: (button: HTMLButtonElement | null) => {
                newTerminalButton = button;
              },
            },
          ];
        },
      },
    ],
  };
}
