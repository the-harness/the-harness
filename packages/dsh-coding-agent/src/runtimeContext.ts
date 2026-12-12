import type { DshSubagentService } from "@harness/dsh-subagent";

export type DshSandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type DshApprovalPolicy = "ask" | "never";

export interface RuntimeContextSection {
  readonly name: string;
  readonly order: number;
  readonly text: string;
}

export interface RuntimeContextInput {
  readonly cwd: string;
  readonly sandboxMode: DshSandboxMode;
  readonly approvalPolicy: DshApprovalPolicy;
  readonly subagent?: DshSubagentService;
  readonly teamEnabled: boolean;
}

export function buildRuntimeContextSections(
  input: RuntimeContextInput,
): readonly RuntimeContextSection[] {
  const sections: RuntimeContextSection[] = [
    {
      name: "working-directory:current",
      order: 100,
      text: `Current working directory: ${JSON.stringify(input.cwd)}.`,
    },
    {
      name: "sandbox:policy",
      order: 110,
      text: renderSandboxPolicy(input.sandboxMode, input.cwd),
    },
    {
      name: "approval:policy",
      order: 115,
      text: renderApprovalPolicy(input.subagent?.isSubagent ? "never" : input.approvalPolicy),
    },
  ];

  if (input.subagent) {
    sections.push({
      name: "subagent:identity",
      order: 120,
      text: input.subagent.identityContext({ teamEnabled: input.teamEnabled }),
    });
    const delegation = input.subagent.delegationContext();
    if (delegation) {
      sections.push({
        name: "subagent:delegation",
        order: 121,
        text: delegation,
      });
    }
    const depth = input.subagent.depthContext("subagent");
    if (depth) {
      sections.push({
        name: "tool:subagent:depth",
        order: 122,
        text: depth,
      });
    }
  }

  sections.sort((a, b) => a.order - b.order);
  return sections;
}

function renderSandboxPolicy(mode: DshSandboxMode, workspaceRoot: string): string {
  switch (mode) {
    case "read-only":
      return "Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.";
    case "workspace-write":
      return `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify(workspaceRoot)}. Some platform temporary areas may also be writable.`;
    case "danger-full-access":
      return "Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.";
  }
}

function renderApprovalPolicy(policy: DshApprovalPolicy): string {
  if (policy === "never") {
    return "Approval prompts are disabled in this session: actions that require approval are rejected automatically — do not request sandbox escalation (do not set `sandbox_permissions`).";
  }
  return "Approval prompts are enabled in this session: operations that require approval may ask through the configured answerers; without an available answerer, the request fails closed.";
}

export function renderRuntimeContextSnapshot(
  sections: readonly RuntimeContextSection[],
  isFirst: boolean,
): string {
  const intro = isFirst
    ? "The following information describes your current session:"
    : "The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.";
  const body = sections
    .map((s) => s.text)
    .join("\n\n")
    .replace(/<\/system-reminder\s*>/gi, (tag) => `<\\${tag.slice(1)}`);
  return `<system-reminder>\n${intro}\n\n${body}\n</system-reminder>`;
}

export function runtimeContextEqual(
  a: readonly RuntimeContextSection[] | undefined,
  b: readonly RuntimeContextSection[],
): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.name !== b[i]!.name || a[i]!.text !== b[i]!.text) return false;
  }
  return true;
}
