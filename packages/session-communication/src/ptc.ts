import { brand } from "@harness/brand";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { type PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionDigestStore } from "@harness/session-digest";
import { ExtensibleFields, serializeValue } from "@harness/variants";
import {
  sessionCreatedAtField,
  sessionParentIdField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionListService } from "@harness/session-list";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SessionRuntime } from "@harness/session-runtime";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { SessionCommunication } from "./index.ts";
import skillContent from "./SKILL.md?raw";

export interface PtcSessionEntry {
  readonly id: string;
  readonly parentId?: string;
  readonly archived?: true;
  readonly archivedAt?: number;
  readonly digest: Readonly<Record<string, unknown>>;
}

const SESSIONS_DECLARATIONS = `// Read the \`sessions\` skill via SkillFs before using Sessions.
declare const Sessions: ...;`;

function assertNonEmptyString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value;
}

function assertPlainObject(value: unknown, fnName: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${fnName}: options must be a plain object`);
  }
  return value as Record<string, unknown>;
}

export const useSessionsPtcNamespace = defineSetup(() => {
  const communication = inject(SessionCommunication);
  const sessions = inject(SessionManager);
  const digests = optionalInject(SessionDigestStore);
  const archive = optionalInject(SessionArchiveService);
  const sessionList = optionalInject(SessionListService);
  const selfId = inject(SessionRuntime).id;
  optionalInject(BuiltinSkillsService)?.useSkill("sessions", { "SKILL.md": skillContent });

  const readDigests = async (
    ids: readonly SessionId[],
  ): Promise<ReadonlyMap<SessionId, Readonly<Record<string, unknown>>>> => {
    if (!digests || ids.length === 0) return new Map();
    const preCached = new Set(ids.filter((id) => digests.digests.has(id)));
    const loaded = await digests.loadMany(ids);
    const out = new Map<SessionId, Readonly<Record<string, unknown>>>();
    for (const [id, digest] of loaded) {
      out.set(id, ExtensibleFields.serialize(digest, serializeValue));
    }
    for (const id of ids) {
      if (!preCached.has(id)) digests.evict(id);
    }
    return out;
  };

  usePtcNamespace({
    name: "Sessions",
    description:
      "Manage global sessions (list, create, archive/unarchive) and send asynchronous messages to other sessions",
    declarations: SESSIONS_DECLARATIONS,
    create(ctx: PtcExecutionContext) {
      return {
        selfId,

        list: async (opts?: { readonly includeArchived?: boolean }) => {
          assertPlainObject(opts, "Sessions.list");
          const entries: PtcSessionEntry[] = [];
          const activeItems = sessionList?.hotHost.items ?? [];
          const activeDigests = await readDigests(activeItems.map((item) => item.id));
          for (const item of activeItems) {
            const raw = activeDigests.get(item.id);
            entries.push({
              id: item.id,
              ...(item.parentId !== undefined ? { parentId: item.parentId } : {}),
              digest: raw ? structuredClone(raw) : {},
            });
          }
          if (opts?.includeArchived && archive) {
            const page = await archive.list({ limit: 100 });
            const archivedDigests = await readDigests(page.items.map((item) => item.id));
            for (const record of page.items) {
              const raw = archivedDigests.get(record.id);
              entries.push({
                id: record.id,
                ...(record.parentId !== undefined ? { parentId: record.parentId } : {}),
                archived: true as const,
                archivedAt: record.archivedAt,
                digest: raw ? structuredClone(raw) : {},
              });
            }
          }
          return entries;
        },

        create: async (opts?: {
          readonly title?: string;
          readonly parentId?: string;
          readonly workspaceId?: string;
        }) => {
          assertPlainObject(opts, "Sessions.create");
          ctx.signal.throwIfAborted();

          let parentId: SessionId | undefined;
          if (opts?.parentId !== undefined) {
            const rawParentId = brand<SessionId>(
              assertNonEmptyString(opts.parentId, "Sessions.create: parentId"),
            );
            if (!(await sessions.exists(rawParentId))) {
              throw new Error(`Parent session '${rawParentId}' does not exist`);
            }
            parentId = rawParentId;
          }

          let workspaceId: WorkspaceId | undefined;
          if (opts?.workspaceId !== undefined) {
            workspaceId = brand<WorkspaceId>(
              assertNonEmptyString(opts.workspaceId, "Sessions.create: workspaceId"),
            );
          } else {
            workspaceId = (await digests?.load(selfId))?.get(sessionWorkspaceIdField);
          }

          let title: string | undefined;
          if (opts?.title !== undefined) {
            title = assertNonEmptyString(opts.title, "Sessions.create: title").trim();
          }

          const id = brand<SessionId>(crypto.randomUUID());
          const digest = digests?.get(id);
          if (digest) {
            if (workspaceId !== undefined) digest.set(sessionWorkspaceIdField, workspaceId);
            if (parentId !== undefined) digest.set(sessionParentIdField, parentId);
            digest.set(sessionCreatedAtField, Date.now());
            if (title !== undefined) {
              digest.set(sessionTitleField, title);
              digest.set(sessionTitleSourceField, "custom");
            }
          }

          await sessions.create(id);

          ctx.log({
            type: "info",
            op: "create",
            blocks: [TextBlock.create({ text: title ? `${id} (${title})` : id })],
          });
          return id;
        },

        sendMessage: async (targetId: string, prompt: string) => {
          assertNonEmptyString(targetId, "Sessions.sendMessage: targetId");
          assertNonEmptyString(prompt, "Sessions.sendMessage: prompt");
          ctx.signal.throwIfAborted();

          await communication.send(
            targetId,
            [
              UserMessage.create({
                content: [TextBlock.create({ text: prompt })],
              }),
            ],
            ctx.signal,
          );

          ctx.log({
            type: "info",
            op: "sendMessage",
            blocks: [TextBlock.create({ text: `-> ${targetId}` })],
          });
        },

        archive: async (id: string) => {
          assertNonEmptyString(id, "Sessions.archive: id");
          if (id === selfId) {
            throw new Error("Cannot archive the current session");
          }
          archive?.archive(brand<SessionId>(id));
          ctx.log({
            type: "info",
            op: "archive",
            blocks: [TextBlock.create({ text: id })],
          });
        },

        unarchive: async (id: string) => {
          assertNonEmptyString(id, "Sessions.unarchive: id");
          archive?.unarchive(brand<SessionId>(id));
          ctx.log({
            type: "info",
            op: "unarchive",
            blocks: [TextBlock.create({ text: id })],
          });
        },
      };
    },
  });
});
