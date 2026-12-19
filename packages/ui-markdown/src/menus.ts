import { Menu, MenuAction } from "@harness/ui-menu";

export interface CodeMenuContext {
  readonly code: string;
  readonly language: string;
  readonly selection: string;
  readonly selectAll: () => void;
}

export function createCodeMenu(): Menu<CodeMenuContext, "clipboard"> {
  return new Menu({
    clipboard: (context: CodeMenuContext) => [
      new MenuAction({ id: "copy", label: "Copy", disabled: !context.selection, run: () => navigator.clipboard.writeText(context.selection) }),
      new MenuAction({ id: "copy-code", label: "Copy Code", disabled: !context.code, run: () => navigator.clipboard.writeText(context.code) }),
      new MenuAction({ id: "select-all", label: "Select All", run: context.selectAll }),
    ],
  });
}
