import type { SessionId } from "@harness/session-manager/types";
import { TabDescriptor, type OpenTabOptions, type UiTabsService } from "@harness/ui-workbench";
import { variant } from "@harness/variants";

@variant("core:web:kimi-subagent-inspector-tab")
export class SubagentInspectorTabDescriptor extends TabDescriptor {
  declare readonly agentId: string;
  declare readonly sessionId: SessionId;
  declare readonly title?: string;

  get key(): string {
    return `kimi-subagent:${this.sessionId}:${this.agentId}`;
  }

  get defaultTitle(): string {
    return this.title ?? this.agentId;
  }
}

export function openSubagentInspectorTab(
  tabs: UiTabsService,
  input: {
    readonly agentId: string;
    readonly sessionId: SessionId;
    readonly title?: string;
  },
  options?: OpenTabOptions,
): void {
  const existingInspectorGroup = [...tabs.tabs.values()]
    .filter(({ descriptor }) => descriptor instanceof SubagentInspectorTabDescriptor)
    .map(({ tabId }) => tabs.groupForPanel(tabId))
    .find((id) => id !== undefined);

  const openOptions: OpenTabOptions =
    options ??
    (existingInspectorGroup
      ? { groupId: existingInspectorGroup }
      : {
          split: {
            direction: "right",
            referenceGroupId: tabs.groupForPanel("chat"),
            belowWhenNarrowerThan: 640,
          },
        });

  tabs.open(
    SubagentInspectorTabDescriptor.create({
      agentId: input.agentId,
      sessionId: input.sessionId,
      title: input.title,
    }),
    openOptions,
  );
}
