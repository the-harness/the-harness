import type { ExtensionContributionSnapshot } from "@harness/vscode-contributions";

export interface ResourceLabelFormatter {
  readonly scheme: string;
  readonly authority?: string;
  readonly formatting: {
    readonly label: string;
    readonly separator?: string;
    readonly stripPathStartingSeparator?: boolean;
    readonly workspaceSuffix?: string;
  };
}

export function readResourceLabelFormatters(
  snapshots: readonly ExtensionContributionSnapshot[],
): readonly ResourceLabelFormatter[] {
  const formatters: ResourceLabelFormatter[] = [];
  for (const snapshot of snapshots) {
    const raw = (snapshot.contributes as { resourceLabelFormatters?: unknown }).resourceLabelFormatters;
    if (!Array.isArray(raw)) continue;
    for (const item of raw as readonly {
      scheme?: unknown;
      authority?: unknown;
      formatting?: {
        label?: unknown;
        separator?: unknown;
        stripPathStartingSeparator?: unknown;
        workspaceSuffix?: unknown;
      };
    }[]) {
      if (typeof item?.scheme !== "string" || !item.scheme) continue;
      if (typeof item.formatting?.label !== "string" || !item.formatting.label) continue;
      formatters.push({
        scheme: item.scheme,
        authority: typeof item.authority === "string" ? item.authority : undefined,
        formatting: {
          label: item.formatting.label,
          separator: typeof item.formatting.separator === "string" ? item.formatting.separator : undefined,
          stripPathStartingSeparator:
            typeof item.formatting.stripPathStartingSeparator === "boolean"
              ? item.formatting.stripPathStartingSeparator
              : undefined,
          workspaceSuffix:
            typeof item.formatting.workspaceSuffix === "string"
              ? item.formatting.workspaceSuffix
              : undefined,
        },
      });
    }
  }
  return formatters;
}

export function formatResourceLabel(
  uri: { readonly scheme: string; readonly authority?: string; readonly path: string },
  formatters: readonly ResourceLabelFormatter[],
): string {
  const match =
    formatters.find((f) => f.scheme === uri.scheme && f.authority === uri.authority) ??
    formatters.find((f) => f.scheme === uri.scheme && !f.authority);
  if (!match) return uri.path;
  let path = uri.path;
  if (match.formatting.stripPathStartingSeparator && path.startsWith("/")) {
    path = path.slice(1);
  }
  if (match.formatting.separator && match.formatting.separator !== "/") {
    path = path.replaceAll("/", match.formatting.separator);
  }
  return match.formatting.label
    .replaceAll("${scheme}", uri.scheme)
    .replaceAll("${authority}", uri.authority ?? "")
    .replaceAll("${path}", path);
}
