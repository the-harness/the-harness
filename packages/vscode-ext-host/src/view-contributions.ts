// @unocss-include
import type { ExtensionContributionSnapshot } from "@harness/vscode-contributions";
import { resolveExtensionAssetIconClass } from "@harness/vscode-contributions/asset-icons";

export interface ContributedView {
  readonly id: string;
  readonly name: string;
  readonly type: "tree" | "webview";
  readonly when?: string;
  readonly visibility?: string;
}

export interface ContributedViewWelcome {
  readonly view: string;
  readonly contents: string;
  readonly when?: string;
  readonly group?: string;
}

export interface ContributedViewContainer {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly location: "right" | "below";
  readonly views: readonly ContributedView[];
}

interface RawViewContainer {
  readonly id?: unknown;
  readonly title?: unknown;
  readonly icon?: unknown;
}

interface RawView {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly type?: unknown;
  readonly when?: unknown;
  readonly visibility?: unknown;
}

const builtInContainers: Record<
  string,
  { readonly title: string; readonly icon: string; readonly location: "right" | "below" }
> = {
  explorer: { title: "Explorer", icon: "i-codicon-files", location: "right" },
  scm: { title: "Source Control", icon: "i-codicon-source-control", location: "right" },
  debug: { title: "Run and Debug", icon: "i-codicon-debug-alt", location: "right" },
  test: { title: "Testing", icon: "i-codicon-beaker", location: "right" },
  remote: { title: "Remote Explorer", icon: "i-codicon-remote-explorer", location: "right" },
  terminal: { title: "Terminal", icon: "i-codicon-terminal", location: "below" },
  output: { title: "Output", icon: "i-codicon-output", location: "below" },
  refactor: { title: "Refactor Preview", icon: "i-codicon-lightbulb", location: "below" },
};

function resolveCodiconAlias(snapshot: ExtensionContributionSnapshot, id: string): string {
  const icons = (
    snapshot.contributes as { icons?: Record<string, { default?: unknown }> } | undefined
  )?.icons;
  const alias = icons?.[id]?.default;
  if (typeof alias === "string") {
    const clean = alias.trim().replace(/^\$\((.+)\)$/, "$1");
    if (/^[a-z0-9-]+$/i.test(clean)) return clean;
  }
  return id;
}

function normalizeIcon(icon: unknown, snapshot: ExtensionContributionSnapshot): string {
  if (typeof icon === "string") {
    const match = /^\$\(([a-z0-9-]+)\)$/i.exec(icon.trim());
    if (match) return `i-codicon-${resolveCodiconAlias(snapshot, match[1]!)}`;
  }
  return resolveExtensionAssetIconClass(snapshot, icon, { mask: true }) ?? "i-codicon-extensions";
}

export function readViewContributions(
  snapshots: readonly ExtensionContributionSnapshot[],
): readonly ContributedViewContainer[] {
  const containers = new Map<
    string,
    { title: string; icon: string; location: "right" | "below"; views: ContributedView[] }
  >();
  const ensureContainer = (id: string, defaultLocation: "right" | "below" = "right") => {
    let entry = containers.get(id);
    if (!entry) {
      const builtIn = builtInContainers[id];
      entry = {
        title: builtIn?.title ?? id,
        icon: builtIn?.icon ?? "i-codicon-extensions",
        location: builtIn?.location ?? defaultLocation,
        views: [],
      };
      containers.set(id, entry);
    }
    return entry;
  };

  for (const snapshot of snapshots) {
    const contributes = snapshot.contributes as {
      viewsContainers?: {
        activitybar?: readonly RawViewContainer[];
        panel?: readonly RawViewContainer[];
        secondarySidebar?: readonly RawViewContainer[];
      };
      views?: Record<string, readonly RawView[]>;
    };

    for (const raw of [
      ...(contributes.viewsContainers?.activitybar ?? []),
      ...(contributes.viewsContainers?.secondarySidebar ?? []),
    ]) {
      if (typeof raw?.id !== "string" || !raw.id) continue;
      const entry = ensureContainer(raw.id, "right");
      if (typeof raw.title === "string" && raw.title) entry.title = raw.title;
      entry.icon = normalizeIcon(raw.icon, snapshot);
      entry.location = "right";
    }

    for (const raw of contributes.viewsContainers?.panel ?? []) {
      if (typeof raw?.id !== "string" || !raw.id) continue;
      const entry = ensureContainer(raw.id, "below");
      if (typeof raw.title === "string" && raw.title) entry.title = raw.title;
      entry.icon = normalizeIcon(raw.icon, snapshot);
      entry.location = "below";
    }

    for (const [containerId, rawViews] of Object.entries(contributes.views ?? {})) {
      if (!Array.isArray(rawViews) || !rawViews.length) continue;
      const entry = ensureContainer(containerId);
      for (const raw of rawViews) {
        if (typeof raw?.id !== "string" || !raw.id) continue;
        if (entry.views.some((view) => view.id === raw.id)) continue;
        entry.views.push({
          id: raw.id,
          name: typeof raw.name === "string" ? raw.name : raw.id,
          type: raw.type === "webview" ? "webview" : "tree",
          when: typeof raw.when === "string" ? raw.when : undefined,
          visibility: typeof raw.visibility === "string" ? raw.visibility : undefined,
        });
      }
    }
  }

  return Array.from(containers.entries())
    .filter(([, entry]) => entry.views.length > 0)
    .map(([id, entry]) => ({ id, ...entry }));
}

export function readViewsWelcome(
  snapshots: readonly ExtensionContributionSnapshot[],
): readonly ContributedViewWelcome[] {
  const welcomes: ContributedViewWelcome[] = [];
  for (const snapshot of snapshots) {
    const rawList = (snapshot.contributes as { viewsWelcome?: unknown }).viewsWelcome;
    if (!Array.isArray(rawList)) continue;
    for (const raw of rawList as readonly {
      view?: unknown;
      contents?: unknown;
      when?: unknown;
      group?: unknown;
    }[]) {
      if (typeof raw?.view !== "string" || !raw.view) continue;
      if (typeof raw.contents !== "string" || !raw.contents) continue;
      welcomes.push({
        view: raw.view,
        contents: raw.contents,
        when: typeof raw.when === "string" ? raw.when : undefined,
        group: typeof raw.group === "string" ? raw.group : undefined,
      });
    }
  }
  return welcomes;
}
