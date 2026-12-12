import { SupplementaryField } from "@harness/agent-loop";
import { Message, MessageMeta, SystemMessage } from "@harness/llm";
import { getCurrentScope, onScopeDispose, toValue, type MaybeRefOrGetter } from "reactivity";
import { z } from "zod";

export interface ContextSourceOptions {
  readonly formatUpdate?: (next: Message, previous: Message) => Message | undefined;
  readonly formatRemoval?: (previous: Message) => Message | undefined;
}

const ContextSourceField = MessageMeta.defineField(
  "core:context-injection:source",
  z.object({
    id: z.string(),
    signature: z.string().nullable(),
  }),
);

interface SourceRegistration {
  readonly id: string;
  readonly source: MaybeRefOrGetter<Message | undefined>;
  readonly options?: ContextSourceOptions;
}

interface CommittedSource {
  readonly message: Message;
  readonly signature: string | null;
}

export class ContextInjectionService {
  private readonly registrations: SourceRegistration[] = [];
  private readonly lastOptions = new Map<string, ContextSourceOptions>();

  useSource(
    id: string,
    source: MaybeRefOrGetter<Message | undefined>,
    options?: ContextSourceOptions,
  ): void {
    if (!getCurrentScope()?.active) {
      throw new Error("ContextInjectionService.useSource() requires an active EffectScope");
    }
    const entry: SourceRegistration = { id, source, options };
    this.registrations.push(entry);
    if (options !== undefined) {
      this.lastOptions.set(id, options);
    } else {
      this.lastOptions.delete(id);
    }
    onScopeDispose(() => {
      const index = this.registrations.indexOf(entry);
      if (index >= 0) this.registrations.splice(index, 1);
    });
  }

  /** @internal */
  seedInitialBatch(messages: readonly Message[]): readonly Message[] {
    const seen = collectLatest(messages);
    const systemMessages: Message[] = [];
    const otherMessages: Message[] = [];

    for (const [id, reg] of this.activeSources()) {
      if (seen.has(id)) continue;
      const message = toValue(reg.source);
      if (message === undefined) continue;
      const stamped = stampMessage(message, id, messageSignature(message));
      if (stamped instanceof SystemMessage) {
        systemMessages.push(stamped);
      } else {
        otherMessages.push(stamped);
      }
    }

    if (systemMessages.length === 0 && otherMessages.length === 0) {
      return messages;
    }
    return [...systemMessages, ...otherMessages, ...messages];
  }

  /** @internal */
  collectUpdates(history: readonly Message[], pending: readonly Message[]): Message[] {
    const seen = collectLatest([...history, ...pending]);
    const active = this.activeSources();
    const appended: Message[] = [];

    for (const [id, reg] of active) {
      const current = toValue(reg.source);
      const currentSig = current === undefined ? null : messageSignature(current);
      const committed = seen.get(id);
      const previousSig = committed?.signature;

      if (previousSig === currentSig || (previousSig === undefined && currentSig === null)) {
        continue;
      }

      if (current !== undefined) {
        const rendered =
          committed !== undefined && committed.signature !== null && reg.options?.formatUpdate
            ? reg.options.formatUpdate(current, committed.message)
            : current;
        if (rendered !== undefined) {
          appended.push(stampMessage(rendered, id, currentSig));
        }
      } else if (committed !== undefined && committed.signature !== null) {
        const removal = renderRemoval(committed.message, reg.options);
        if (removal !== undefined) {
          appended.push(stampMessage(removal, id, null));
        }
      }
    }

    for (const [id, committed] of seen) {
      if (active.has(id) || committed.signature === null) continue;
      const removal = renderRemoval(committed.message, this.lastOptions.get(id));
      if (removal !== undefined) {
        appended.push(stampMessage(removal, id, null));
      }
    }

    return appended;
  }

  private activeSources(): Map<string, SourceRegistration> {
    const map = new Map<string, SourceRegistration>();
    for (const entry of this.registrations) {
      map.set(entry.id, entry);
    }
    return map;
  }
}

function renderRemoval(
  previous: Message,
  options?: ContextSourceOptions,
): Message | undefined {
  if (options?.formatRemoval) {
    return options.formatRemoval(previous);
  }
  if (previous instanceof SystemMessage && previous.sectionId !== undefined) {
    return SystemMessage.create({ sectionId: previous.sectionId, content: [] });
  }
  return undefined;
}

function messageSignature(message: Message): string {
  const serialized = Message.serialize(message) as Record<string, unknown>;
  const { id: _id, meta: _meta, ...rest } = serialized;
  return JSON.stringify(rest);
}

function collectLatest(messages: readonly Message[]): Map<string, CommittedSource> {
  const map = new Map<string, CommittedSource>();
  for (const message of messages) {
    const entry = message.meta.get(ContextSourceField);
    if (entry !== undefined) {
      map.set(entry.id, { message, signature: entry.signature });
    }
  }
  return map;
}

function stampMessage(message: Message, id: string, signature: string | null): Message {
  const clone = Message.deserialize(Message.serialize(message));
  clone.meta.set(SupplementaryField, true);
  clone.meta.set(ContextSourceField, { id, signature });
  return clone;
}
