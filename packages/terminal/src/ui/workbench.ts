import { defineComponent, h, shallowRef } from "vue";
import { inject } from "@harness/di";
import { UiWorkbenchService, ViewProgressSlot } from "@harness/ui-workbench";
import { TerminalPanel, UiTerminalService } from "./index.ts";

export function useTerminalWorkbench(): void {
  const workbench = inject(UiWorkbenchService);
  const terminalService = inject(UiTerminalService);
  const panel = shallowRef<InstanceType<typeof TerminalPanel> | null>(null);
  let newTerminalButton: HTMLButtonElement | null = null;
  const TerminalHeaderTitle = defineComponent({
    props: { viewId: { type: String, required: true } },
    setup(props, { slots }) {
      return () => {
        const active =
          props.viewId === "terminal" && terminalService.narrowTabs.value
            ? terminalService.terminals.find((item) => item.id === terminalService.activeId.value)
            : undefined;
        return [
          active
            ? h(
                "span",
                {
                  class:
                    "ml-auto mr-1 flex min-w-0 items-center gap-1.5 text-[11px] font-normal text-[var(--muted)]",
                  title: active.title,
                },
                [
                  h("span", {
                    class: "i-codicon-terminal h-3.5 w-3.5 shrink-0 opacity-80",
                    "aria-hidden": "true",
                  }),
                  h("span", { class: "truncate" }, active.title),
                ],
              )
            : null,
          slots.default?.(),
        ];
      };
    },
  });
  ViewProgressSlot.use(TerminalHeaderTitle);
  workbench.use({
    id: "harness.terminal",
    panels: [
      {
        id: "terminal",
        title: "Terminal",
        icon: "i-codicon-terminal",
        component: defineComponent({
          setup() {
            const initialFocus = document.activeElement;
            return () => h(TerminalPanel, {
              ref: panel,
              initialFocus,
              onEmptyFocus: () => newTerminalButton?.focus(),
            });
          },
        }),
        location: "below",
        presentation: "view",
        get titleActions() {
          if (!panel.value) return [];
          return [{
            id: "new-terminal",
            title: "New Terminal",
            icon: "i-codicon-add",
            run: panel.value.createTerminal,
            buttonRef: (button: HTMLButtonElement | null) => { newTerminalButton = button; },
          }];
        },
      },
    ],
  });
}
