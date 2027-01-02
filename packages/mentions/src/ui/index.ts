import { ChatComposerPopupSlot } from "@harness/chat-composer/ui";
import { defineSetup } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { SessionId } from "@harness/session-manager/types";
import { computed, type ComputedRef } from "vue";
import type { MentionBlock } from "../index.ts";
import MentionPopup from "./MentionPopup.vue";

export interface MentionItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly icon?: string;
  readonly matchRanges?: readonly (readonly [number, number])[];
  createBlock(): MentionBlock;
}

export interface MentionMenuEntry extends MentionItem {
  readonly providerLabel: string;
}

export interface MentionProvider {
  readonly id: string;
  readonly label: string;
  search(
    query: string,
    sessionId?: SessionId,
    signal?: AbortSignal,
  ): readonly MentionItem[] | Promise<readonly MentionItem[]>;
}

// Extensible interface: collects @-mention providers for the current session.
export interface UiMentionHooks {
  readonly collect: HookSlot<void, readonly MentionProvider[]>;
}

export class UiMentionService {
  readonly hooks: UiMentionHooks = {
    collect: new HookSlot(),
  };

  private readonly providers: ComputedRef<readonly MentionProvider[]> = computed(() => {
    const seen = new Set<string>();
    const unique: MentionProvider[] = [];
    for (const provider of this.hooks.collect.run(undefined, () => [])) {
      if (seen.has(provider.id)) continue;
      seen.add(provider.id);
      unique.push(provider);
    }
    return unique;
  });

  async *search(
    query: string,
    sessionId?: SessionId,
    signal?: AbortSignal,
  ): AsyncIterable<readonly MentionMenuEntry[]> {
    const providers = this.providers.value;
    if (providers.length === 0) return;

    const groups = new Map<string, readonly MentionMenuEntry[]>();
    const pending: Array<Promise<void>> = [];
    const flatten = () => providers.flatMap((p) => groups.get(p.id) ?? []);

    for (const provider of providers) {
      const wrap = (list: readonly MentionItem[]) =>
        list.map((item) => ({ ...item, providerLabel: provider.label }));
      const result = provider.search(query, sessionId, signal);
      if (result instanceof Promise) {
        pending.push(
          result
            .then((list) => {
              if (!signal?.aborted) groups.set(provider.id, wrap(list));
            })
            .catch(() => {}),
        );
      } else {
        groups.set(provider.id, wrap(result));
      }
    }

    if (groups.size > 0) yield flatten();
    if (pending.length > 0) {
      await Promise.all(pending);
      if (!signal?.aborted) yield flatten();
    }
  }
}

export const useMentions = defineSetup(() => {
  ChatComposerPopupSlot.use(MentionPopup);
});
