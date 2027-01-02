import { brand } from "@harness/brand";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { type PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import type { SessionId } from "@harness/session-manager/types";
import { SessionRuntime } from "@harness/session-runtime";
import { DecisionQueueService } from "./index.ts";
import skillContent from "./SKILL.md?raw";
import type {
  DecisionEvidence,
  DecisionListOptions,
  DecisionOption,
  DecisionStatus,
} from "./types.ts";

const DECISION_QUEUE_DECLARATIONS = `// Read the \`decision-queue\` skill via SkillFs before using DecisionQueue.
declare const DecisionQueue: ...;`;

function assertNonEmptyString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

function assertPlainObject(value: unknown, fnName: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${fnName}: argument must be a plain object`);
  }
  return value as Record<string, unknown>;
}

export const useDecisionQueuePtcNamespace = defineSetup(() => {
  const queue = inject(DecisionQueueService);
  const selfId = optionalInject(SessionRuntime)?.id;
  optionalInject(BuiltinSkillsService)?.useSkill("decision-queue", { "SKILL.md": skillContent });

  usePtcNamespace({
    name: "DecisionQueue",
    description:
      "Enqueue irreducible human decisions into the Factory Dashboard and inspect pending or resolved decisions",
    declarations: DECISION_QUEUE_DECLARATIONS,
    create(ctx: PtcExecutionContext) {
      return {
        enqueue: (rawInput: unknown) => {
          ctx.signal.throwIfAborted();
          const input = assertPlainObject(rawInput, "DecisionQueue.enqueue");
          const kind = assertNonEmptyString(input.kind, "DecisionQueue.enqueue: kind");
          const title = assertNonEmptyString(input.title, "DecisionQueue.enqueue: title");
          const summary = assertNonEmptyString(input.summary, "DecisionQueue.enqueue: summary");

          if (!Array.isArray(input.options) || input.options.length === 0) {
            throw new TypeError("DecisionQueue.enqueue: options must be a non-empty array");
          }
          const options: DecisionOption[] = input.options.map((raw, idx) => {
            const obj = assertPlainObject(raw, `DecisionQueue.enqueue: options[${idx}]`);
            const id = assertNonEmptyString(obj.id, `DecisionQueue.enqueue: options[${idx}].id`);
            const label = assertNonEmptyString(
              obj.label,
              `DecisionQueue.enqueue: options[${idx}].label`,
            );
            return {
              id,
              label,
              ...(obj.recommended === true ? { recommended: true } : {}),
            };
          });

          let evidence: DecisionEvidence[] | undefined;
          if (input.evidence !== undefined) {
            if (!Array.isArray(input.evidence)) {
              throw new TypeError("DecisionQueue.enqueue: evidence must be an array");
            }
            evidence = input.evidence.map((raw, idx) => {
              const obj = assertPlainObject(raw, `DecisionQueue.enqueue: evidence[${idx}]`);
              return {
                label: assertNonEmptyString(
                  obj.label,
                  `DecisionQueue.enqueue: evidence[${idx}].label`,
                ),
                urlOrPath: assertNonEmptyString(
                  obj.urlOrPath,
                  `DecisionQueue.enqueue: evidence[${idx}].urlOrPath`,
                ),
              };
            });
          }

          let replyToSessionId: SessionId | undefined;
          if (input.replyToSessionId === undefined) {
            replyToSessionId = selfId;
          } else if (input.replyToSessionId !== null && input.replyToSessionId !== "") {
            replyToSessionId = brand<SessionId>(
              assertNonEmptyString(
                input.replyToSessionId,
                "DecisionQueue.enqueue: replyToSessionId",
              ),
            );
          }

          const item = queue.enqueue({
            kind,
            title,
            summary,
            ...(evidence && evidence.length > 0 ? { evidence } : {}),
            options,
            ...(replyToSessionId ? { replyToSessionId } : {}),
          });

          ctx.log({
            type: "info",
            op: "enqueue",
            blocks: [TextBlock.create({ text: `[${item.kind}] ${item.title} (${item.id})` })],
          });

          return structuredClone(item);
        },

        list: (opts?: DecisionListOptions) => {
          if (opts !== undefined) {
            const obj = assertPlainObject(opts, "DecisionQueue.list");
            if (obj.status !== undefined && obj.status !== "pending" && obj.status !== "resolved") {
              throw new TypeError("DecisionQueue.list: status must be 'pending' or 'resolved'");
            }
            return structuredClone(
              queue.list({ status: obj.status as DecisionStatus | undefined }),
            );
          }
          return structuredClone(queue.list());
        },
      };
    },
  });
});
