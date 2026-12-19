import {
  methods,
  type AgentContext,
  type ClientCapabilities,
  type ElicitationPropertySchema,
  type PermissionOption,
} from "@agentclientprotocol/sdk";
import type { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import {
  SessionInteractionService,
  UserInputInteraction,
  type InteractionEntry,
  type UserInputAnswer,
  type UserInputQuestion,
} from "@harness/user-interaction";
import { effectScope, watch } from "reactivity";

function buildElicitationProperties(
  questions: readonly UserInputQuestion[],
): { properties: Record<string, ElicitationPropertySchema>; required: string[] } {
  const properties: Record<string, ElicitationPropertySchema> = {};
  const required: string[] = [];

  for (const q of questions) {
    required.push(q.id);
    const options = q.options ?? [];
    const title = q.header ?? q.id;
    const description = q.question;

    if (options.length > 0 && !q.allowCustom) {
      if (q.multiSelect) {
        properties[q.id] = {
          type: "array",
          title,
          description,
          minItems: 1,
          items: {
            anyOf: options.map((opt) => ({
              const: opt.label,
              title: opt.label,
            })),
          },
        };
      } else {
        properties[q.id] = {
          type: "string",
          title,
          description,
          oneOf: options.map((opt) => ({
            const: opt.label,
            title: opt.label,
          })),
        };
      }
    } else {
      properties[q.id] = {
        type: "string",
        title,
        description,
        minLength: 1,
      };
    }
  }

  return { properties, required };
}

function mapElicitationContentToAnswers(
  questions: readonly UserInputQuestion[],
  content: Record<string, unknown>,
): UserInputAnswer[] {
  return questions.map((q) => {
    const raw = content[q.id];
    const options = q.options ?? [];
    if (Array.isArray(raw)) {
      const selected = raw.filter(
        (item): item is string =>
          typeof item === "string" && options.some((opt) => opt.label === item),
      );
      return { id: q.id, selected };
    }
    if (typeof raw === "string") {
      if (options.some((opt) => opt.label === raw)) {
        return { id: q.id, selected: [raw] };
      }
      return { id: q.id, selected: [], custom: raw };
    }
    return { id: q.id, selected: [] };
  });
}

async function resolveUserInputEntry(
  entry: InteractionEntry,
  request: UserInputInteraction,
  sessionId: SessionId,
  service: SessionInteractionService,
  client: AgentContext,
  capabilities: ClientCapabilities | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (capabilities?.elicitation?.form) {
    try {
      const { properties, required } = buildElicitationProperties(request.questions);
      const message = request.questions.map((q) => q.question).join("\n\n");
      const response = await client.request(
        methods.client.elicitation.create,
        {
          sessionId,
          mode: "form",
          message,
          requestedSchema: {
            type: "object",
            properties,
            required,
          },
        },
        { signal },
      );

      if (response.action === "accept" && response.content) {
        const answers = mapElicitationContentToAnswers(
          request.questions,
          response.content,
        );
        if (service.resolve(entry.id, { status: "resolved", data: { answers } })) {
          return;
        }
      }
      service.resolve(entry.id, {
        status: "cancelled",
        reason: `Elicitation ${response.action}`,
      });
      return;
    } catch {
      service.resolve(entry.id, { status: "cancelled" });
      return;
    }
  }

  // Fallback to session/request_permission for clients without form elicitation.
  const first = request.questions[0];
  if (!first || !first.options || first.options.length === 0 || request.questions.length > 1) {
    service.resolve(entry.id, {
      status: "cancelled",
      reason: "ACP client does not support form elicitation",
    });
    return;
  }

  const options: PermissionOption[] = first.options.map((opt, index) => ({
    optionId: `option:${index}`,
    name: opt.label,
    kind: "allow_once",
  }));
  options.push({
    optionId: "reject",
    name: "Cancel",
    kind: "reject_once",
  });

  try {
    const response = await client.request(
      methods.client.session.requestPermission,
      {
        sessionId,
        toolCall: {
          toolCallId: request.callId ?? entry.id,
          title: first.question,
          kind: "other",
          status: "pending",
        },
        options,
      },
      { signal },
    );

    if (response.outcome.outcome === "selected") {
      const selectedId = response.outcome.optionId;
      if (selectedId.startsWith("option:")) {
        const idx = Number(selectedId.slice("option:".length));
        const chosen = first.options[idx];
        if (chosen) {
          service.resolve(entry.id, {
            status: "resolved",
            data: { answers: [{ id: first.id, selected: [chosen.label] }] },
          });
          return;
        }
      }
    }
    service.resolve(entry.id, { status: "cancelled" });
  } catch {
    service.resolve(entry.id, { status: "cancelled" });
  }
}

export function startInteractionBridge(options: {
  readonly sessionId: SessionId;
  readonly sessionScope: Scope;
  readonly client: AgentContext;
  readonly capabilities: ClientCapabilities | undefined;
  readonly signal: AbortSignal;
}): () => void {
  const { sessionId, sessionScope, client, capabilities, signal } = options;
  const service = sessionScope.getOptional(SessionInteractionService);
  if (!service) return () => {};

  const handled = new Set<string>();
  const scope = effectScope();

  scope.run(() => {
    watch(
      () => service.pending.value,
      (entries) => {
        for (const entry of entries) {
          if (handled.has(entry.id)) continue;
          handled.add(entry.id);
          if (entry.request instanceof UserInputInteraction) {
            void resolveUserInputEntry(
              entry,
              entry.request,
              sessionId,
              service,
              client,
              capabilities,
              signal,
            );
          } else {
            service.resolve(entry.id, {
              status: "cancelled",
              reason: "Unsupported interaction type in ACP",
            });
          }
        }
      },
      { immediate: true },
    );
  });

  const onAbort = () => {
    for (const entry of service.pending.value) {
      service.resolve(entry.id, { status: "cancelled" });
    }
  };
  signal.addEventListener("abort", onAbort, { once: true });

  return () => {
    signal.removeEventListener("abort", onAbort);
    scope.stop();
  };
}
