import { ChatInlineBlockSlot } from "@harness/chat-transcript/ui";
import { defineSetup, optionalInject } from "@harness/di";
import { UiMentionService, type MentionItem, type MentionProvider } from "@harness/mentions/ui";
import { UiSessionListService } from "@harness/session-list/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionTitleService } from "@harness/session-title/ui";
import Fuse from "fuse.js";
import { SessionMentionBlock } from "../index.ts";
import SessionMentionChip from "./SessionMentionChip.vue";

function formatSessionMentionText(label: string, sessionId: SessionId): string {
  return `[Referenced session "${label}" (id: ${sessionId})]`;
}

export const useSessionMentions = defineSetup(() => {
  ChatInlineBlockSlot.use(SessionMentionChip);

  const mentions = optionalInject(UiMentionService);
  const sessionList = optionalInject(UiSessionListService);
  const titles = optionalInject(UiSessionTitleService);
  if (!mentions || !sessionList) return;

  const provider: MentionProvider = {
    id: "core:sessions",
    label: "Sessions",
    search(query, sessionId) {
      const candidates = sessionList.hotItems.value
        .filter((s) => s.id !== sessionId)
        .map((s) => ({
          id: s.id,
          label: s.title || titles?.title(s.id) || "New conversation",
          shortId: s.id.slice(0, 8),
        }));

      const toItem = (
        item: { id: SessionId; label: string; shortId: string },
        matchRanges?: readonly (readonly [number, number])[],
      ): MentionItem => ({
        id: item.id,
        label: item.label,
        description: item.shortId,
        icon: "i-codicon-comment-discussion",
        matchRanges,
        createBlock: () =>
          SessionMentionBlock.create({
            sessionId: item.id,
            label: item.label,
            text: formatSessionMentionText(item.label, item.id),
          }),
      });

      const q = query.trim();
      if (!q) return candidates.map((item) => toItem(item));

      const fuse = new Fuse(candidates, {
        keys: [
          { name: "label", weight: 2 },
          { name: "id", weight: 1 },
        ],
        includeMatches: true,
        threshold: 0.4,
      });

      return fuse.search(q).map((hit) => {
        const labelMatch = hit.matches?.find((m) => m.key === "label");
        const ranges = labelMatch?.indices.map(([start, end]) => [start, end + 1] as const);
        return toItem(hit.item, ranges);
      });
    },
  };

  mentions.hooks.collect.use((_, next) => [provider, ...next()]);
});
