import { toValue } from "reactivity";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import {
  extractText,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  type Message,
} from "@harness/llm";
import { AddToolMessage, RemoveToolMessage } from "@harness/llm-tool-update";
import { PtcNamespacesService } from "@harness/ptc-namespaces";
import { ToolCallService } from "@harness/tool-call";
import { ThePtcService } from "./service.ts";
import { createRunCodeTool } from "./tools.ts";
import { PTC_RUN_CODE_TOOL_NAME } from "./types.ts";

function readDeclarationSections(registry: PtcNamespacesService): Readonly<Record<string, string>> {
  const sections: Record<string, string> = {};
  const shared = registry.sharedDeclarations.value.map((d) => toValue(d.declarations));
  if (shared.length > 0) {
    sections.ptc_declarations = `<ptc_declarations>\n${shared.join("\n\n")}\n</ptc_declarations>`;
  }
  for (const ns of registry.namespaces) {
    const header = ns.description ? `// ${ns.name}: ${ns.description}` : `// ${ns.name}`;
    sections[`ptc_ns:${ns.name}`] =
      `<ptc_namespace name="${ns.name}">\n${header}\n${toValue(ns.declarations)}\n</ptc_namespace>`;
  }
  return sections;
}

function prepareDeclarationUpdates(
  registry: PtcNamespacesService,
  messages: readonly Message[],
): readonly SystemMessage[] {
  const systems = snapshotSystemPrompt(
    messages.filter((message): message is SystemMessage => message instanceof SystemMessage),
  );
  const previous = new Map(
    systems.map((message) => [message.sectionId, extractText(message.content)]),
  );
  const current = readDeclarationSections(registry);
  const updates: SystemMessage[] = [];
  for (const [id, text] of Object.entries(current)) {
    if (previous.get(id) !== text) {
      updates.push(
        SystemMessage.create({
          sectionId: id,
          content: [TextBlock.create({ text })],
        }),
      );
    }
  }
  for (const message of systems) {
    const id = message.sectionId;
    if (
      id !== undefined &&
      (id === "ptc_declarations" || id.startsWith("ptc_ns:")) &&
      !Object.hasOwn(current, id)
    ) {
      updates.push(SystemMessage.create({ sectionId: id, content: [] }));
    }
  }
  return updates;
}

export const usePtcServices = defineSetup(() => {
  useServices([PtcNamespacesService, ThePtcService]);
});

export const useRunCodeTool = defineSetup(() => {
  inject(ToolCallService).useTool(createRunCodeTool(inject(ThePtcService)));
});

export const usePtcPrepareMessagesHook = defineSetup(() => {
  const context = optionalInject(Context);
  const registry = inject(PtcNamespacesService);
  inject(ModelInput).hooks.build.use(async (history, next) => {
    if (context) {
      if (context.length === 0) {
        const updates = prepareDeclarationUpdates(registry, context.pending);
        if (updates.length > 0) {
          const insertAt = context.pending.findIndex((m) => !(m instanceof SystemMessage));
          if (insertAt === -1) {
            context.pending.push(...updates);
          } else {
            context.pending.splice(insertAt, 0, ...updates);
          }
        }
      } else {
        const updates = prepareDeclarationUpdates(registry, [...history, ...context.pending]);
        if (updates.length > 0) context.pending.push(...updates);
      }
    }
    const messages = await next(history);
    return messages.filter((msg) => {
      if (msg instanceof AddToolMessage) return msg.tool.name === PTC_RUN_CODE_TOOL_NAME;
      if (msg instanceof RemoveToolMessage) return msg.toolName === PTC_RUN_CODE_TOOL_NAME;
      return true;
    });
  });
});
