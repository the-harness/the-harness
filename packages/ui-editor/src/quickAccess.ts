/* UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: QuickPick. Adaptation: Monaco symbol and line navigation; preview cancellation follows VS Code editorNavigationQuickAccess. */
// @unocss-include
import { defineSetup, inject, optionalInject } from "@harness/di";
import {
  UiQuickAccessService,
  type QuickAccessContext,
  type QuickAccessItem,
} from "@harness/ui-quick-access";
import { UiTabsService } from "@harness/ui-tabs";
import type { editor, IRange, languages } from "monaco-editor";
import { computed, ref, shallowRef, watch } from "vue";
import { UiEditorService } from "./service.ts";

const symbolIcons = [
  "i-codicon-symbol-file", "i-codicon-symbol-namespace", "i-codicon-symbol-namespace",
  "i-codicon-symbol-namespace", "i-codicon-symbol-class", "i-codicon-symbol-method",
  "i-codicon-symbol-property", "i-codicon-symbol-field", "i-codicon-symbol-method",
  "i-codicon-symbol-enum", "i-codicon-symbol-interface", "i-codicon-symbol-method",
  "i-codicon-symbol-variable", "i-codicon-symbol-constant", "i-codicon-symbol-string",
  "i-codicon-symbol-numeric", "i-codicon-symbol-boolean", "i-codicon-symbol-array",
  "i-codicon-symbol-namespace", "i-codicon-symbol-key", "i-codicon-symbol-boolean",
  "i-codicon-symbol-enum-member", "i-codicon-symbol-structure", "i-codicon-symbol-event",
  "i-codicon-symbol-operator", "i-codicon-symbol-parameter",
];

export const useEditorQuickAccess = defineSetup(() => {
  const quickAccess = optionalInject(UiQuickAccessService);
  if (!quickAccess) return;
  const files = inject(UiEditorService);
  const tabs = inject(UiTabsService);

  let lastActiveTabId = "";
  watch(
    () => tabs.groups.value.find((group) => group.isActive)?.activeTabId,
    (tabId) => {
      if (tabId) lastActiveTabId = tabId;
    },
    { immediate: true },
  );

  function createSessionTracker(context: QuickAccessContext) {
    const target = shallowRef<editor.IStandaloneCodeEditor>();
    let targetTab = "";
    let originalView: editor.ICodeEditorViewState | null = null;

    function restoreView() {
      if (target.value?.getModel() && originalView) {
        target.value.restoreViewState(originalView);
      }
    }

    watch(
      () => context.active.value,
      (active) => {
        if (active) {
          targetTab =
            tabs.groups.value.find((group) => group.isActive)?.activeTabId ?? lastActiveTabId;
          target.value = files.getEditorView(targetTab);
          originalView = target.value?.saveViewState() ?? null;
        }
      },
      { immediate: true, flush: "sync" },
    );

    function navigationItem(
      id: string,
      title: string,
      range: IRange,
      description?: string,
    ): QuickAccessItem {
      const view = target.value!;
      const tabId = targetTab;
      return {
        id,
        title,
        description,
        icon: "i-codicon-symbol-method",
        preview: () => {
          if (view.getModel()) view.revealRangeInCenter(range);
        },
        run: () => {
          if (!view.getModel()) return;
          const group = tabs.groups.value.find((group) => group.activeTabId === tabId);
          if (group) tabs.focusGroup(group.id);
          view.setSelection(range);
          view.revealRangeInCenter(range);
          view.focus();
        },
      };
    }

    return {
      target,
      getTargetTab: () => targetTab,
      navigationItem,
      onAccept: () => {
        originalView = null;
      },
      onCancel: () => {
        restoreView();
      },
    };
  }

  quickAccess.useProvider({
    id: "symbols",
    prefix: "@",
    label: "Search symbols",
    placeholder: "Type the name of a symbol to go to.",
    helpDescription: "Go to Symbol in Editor",
    provide(context) {
      const tracker = createSessionTracker(context);
      const symbols = shallowRef<QuickAccessItem[]>([]);
      const loading = ref(false);
      const error = ref("");

      watch(
        () => context.active.value,
        async (active, _, onCleanup) => {
          symbols.value = [];
          loading.value = false;
          error.value = "";
          if (!active || !tracker.target.value) return;
          let stale = false;
          onCleanup(() => {
            stale = true;
          });
          loading.value = true;
          try {
            const result = await files.getDocumentSymbols(tracker.getTargetTab());
            if (stale) return;
            const items: QuickAccessItem[] = [];
            function collect(entries: languages.DocumentSymbol[], container = "") {
              for (const symbol of entries) {
                const range = symbol.selectionRange ?? symbol.range;
                const item = tracker.navigationItem(
                  `symbol:${items.length}`,
                  symbol.name,
                  range,
                  container || symbol.containerName || symbol.detail,
                );
                item.icon = symbolIcons[symbol.kind] ?? "i-codicon-symbol-misc";
                items.push(item);
                if (symbol.children) collect(symbol.children, symbol.name);
              }
            }
            collect(result);
            symbols.value = items;
          } catch (cause) {
            if (!stale) {
              error.value = cause instanceof Error ? cause.message : "Could not load symbols.";
            }
          } finally {
            if (!stale) loading.value = false;
          }
        },
        { immediate: true },
      );

      return {
        items: symbols,
        loading,
        emptyText: computed(() => {
          if (error.value) return error.value;
          return tracker.target.value
            ? "No matching symbols in this editor."
            : "Open a text file to go to a symbol.";
        }),
        onAccept: tracker.onAccept,
        onCancel: tracker.onCancel,
      };
    },
  });

  quickAccess.useProvider({
    id: "line",
    prefix: ":",
    label: "Go to line",
    placeholder: "Type a line number, optionally followed by :column.",
    helpDescription: "Go to Line/Column",
    filter: false,
    provide(context) {
      const tracker = createSessionTracker(context);

      const items = computed<QuickAccessItem[]>(() => {
        const model = tracker.target.value?.getModel();
        if (!context.active.value || !model) return [];
        const match = /^:(-?\d+)(?:[:,#](-?\d+))?\s*$/.exec(context.query.value);
        if (!match) return [];
        let line = Number(match[1]);
        if (line < 0) line = model.getLineCount() + line + 1;
        line = Math.max(1, Math.min(model.getLineCount(), line));
        const requestedColumn = Math.max(1, Number(match[2] ?? 1));
        const content = model.getLineContent(line);
        let column = 1;
        let visibleColumn = 1;
        const tabSize = model.getOptions().tabSize;
        for (const character of content) {
          if (visibleColumn >= requestedColumn) break;
          visibleColumn +=
            character === "\t" ? tabSize - ((visibleColumn - 1) % tabSize) : character.length;
          column += character.length;
        }
        const item = tracker.navigationItem("line", `Go to line ${line}, column ${visibleColumn}`, {
          startLineNumber: line,
          endLineNumber: line,
          startColumn: column,
          endColumn: column,
        });
        item.icon = "i-codicon-go-to-file";
        return [item];
      });

      return {
        items,
        emptyText: computed(() =>
          tracker.target.value
            ? `Enter a line number between 1 and ${tracker.target.value.getModel()?.getLineCount() ?? 1}.`
            : "Open a text file to go to a line.",
        ),
        onAccept: tracker.onAccept,
        onCancel: tracker.onCancel,
      };
    },
  });
});
