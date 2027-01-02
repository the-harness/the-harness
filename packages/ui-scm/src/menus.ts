import type { OsFsPath } from "@harness/fs";
import { scmGroupKey } from "./group-key.ts";
import { Menu, MenuAction } from "@harness/ui-menu";
import type { ScmGroup, ScmProvider, ScmResource, UiScmService } from "./index.ts";
import {
  displayPathForUriLike,
  isFileLikeScheme,
  resolveRawPathOrUri,
  resolveUriLikePath,
} from "./resource-path.ts";

export type ScmMenuContext = { readonly provider: ScmProvider } & (
  | { readonly group?: undefined; readonly resource?: undefined }
  | { readonly group: ScmGroup; readonly groupId: string; readonly resource?: string | ScmResource }
);

export function createScmMenu(
  scm: Pick<UiScmService, "collapsedGroups" | "toggleGroup" | "openResource" | "submitInput">,
  getRoots: () => readonly OsFsPath[],
) {
  return new Menu({
    resource: (context: ScmMenuContext) => {
      const { provider, group, resource } = context;
      if (resource !== undefined) {
        return [MenuAction.create({ id: "open", label: "Open",
          disabled:
            typeof resource !== "string" &&
            !isFileLikeScheme(resource.resourceUri.scheme) &&
            !resource.command,
          run: () => scm.openResource(resource) })];
      }
      if (group) return [
        MenuAction.create({ id: "collapse", label: scm.collapsedGroups.value.has(scmGroupKey(provider.handle, context.groupId)) ? "Expand" : "Collapse",
          run: () => scm.toggleGroup(provider, context.groupId) }),
        MenuAction.create({ id: "copy-paths", label: "Copy Paths", disabled: !group.resources.length,
          run: () => {
            const roots = getRoots();
            return navigator.clipboard.writeText(
              group.resources
                .map((item) => {
                  if (typeof item === "string") {
                    return resolveRawPathOrUri(item, roots)?.path.display ?? item;
                  }
                  if (isFileLikeScheme(item.resourceUri.scheme)) {
                    return (
                      resolveUriLikePath(item.resourceUri, roots)?.path.display ??
                      displayPathForUriLike(item.resourceUri)
                    );
                  }
                  return item.resourceUri.toString();
                })
                .join("\n"),
            );
          } }),
      ];
      return [MenuAction.create({ id: "submit", label: "Submit Message", visible: !!provider.acceptInputCommand && !provider.actionButton,
        disabled: provider.inputEnabled === false || !provider.inputValue.trim(), run: () => scm.submitInput(provider) })];
    },
    clipboard: ({ resource }: ScmMenuContext) => {
      if (resource === undefined) return [];
      const roots = getRoots();
      const file = typeof resource === "string" || isFileLikeScheme(resource.resourceUri.scheme);
      const resolved =
        typeof resource === "string"
          ? resolveRawPathOrUri(resource, roots)
          : resolveUriLikePath(resource.resourceUri, roots);
      const copyPath =
        resolved?.path.display ??
        (typeof resource === "string" ? resource : displayPathForUriLike(resource.resourceUri));
      const relativePath = resolved?.relativePath;
      return [
        MenuAction.create({ id: "copy-path", label: file ? "Copy Path" : "Copy URI",
          run: () =>
            navigator.clipboard.writeText(
              file ? copyPath : (resource as ScmResource).resourceUri.toString(),
            ) }),
        MenuAction.create({ id: "copy-relative-path", label: "Copy Relative Path", visible: file && relativePath !== undefined,
          run: () => navigator.clipboard.writeText(relativePath || ".") }),
      ];
    },
    groups: ({ provider, group }: ScmMenuContext) => {
      if (group) return [];
      const visibleIds = [...provider.groups.entries()]
        .filter(([, entry]) => !entry.hideWhenEmpty || entry.resources.length > 0)
        .map(([id]) => id);
      if (!visibleIds.length) return [];
      const hasExpanded = visibleIds.some((id) => !scm.collapsedGroups.value.has(scmGroupKey(provider.handle, id)));
      const hasCollapsed = visibleIds.some((id) => scm.collapsedGroups.value.has(scmGroupKey(provider.handle, id)));
      return [
        MenuAction.create({ id: "collapse-all", label: "Collapse All Groups", visible: hasExpanded,
          run: () => setGroupsCollapsed(scm, provider, true) }),
        MenuAction.create({ id: "expand-all", label: "Expand All Groups", visible: hasCollapsed,
          run: () => setGroupsCollapsed(scm, provider, false) }),
      ];
    },
  });
}

export function isScmMenuTargetCurrent(providers: readonly ScmProvider[], context: ScmMenuContext): boolean {
  return providers.includes(context.provider) && (!context.group || (
    context.provider.groups.get(context.groupId) === context.group &&
    (context.resource === undefined || context.group.resources.includes(context.resource))
  ));
}

function setGroupsCollapsed(scm: Pick<UiScmService, "collapsedGroups">, provider: ScmProvider, collapsed: boolean): void {
  const next = new Set(scm.collapsedGroups.value);
  for (const id of provider.groups.keys()) {
    const key = scmGroupKey(provider.handle, id);
    if (collapsed) next.add(key);
    else next.delete(key);
  }
  scm.collapsedGroups.value = next;
}
