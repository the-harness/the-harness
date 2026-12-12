import { optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  toValue,
  type ComputedRef,
  type MaybeRefOrGetter,
  type ShallowRef,
} from "reactivity";
import { z } from "zod";
import {
  canonicalizeKeybinding,
  formatAriaKeyshortcuts,
  formatKeybinding,
  isModifierKey,
  matchesKeyChord,
  parseKeybinding,
  platformKey,
  sameKeyChord,
  type KeyChordPart,
  type PlatformKeySpec,
} from "./keys.ts";

export type KeybindingWhen = MaybeRefOrGetter<boolean>;

export interface KeybindingAttachment {
  readonly target?: MaybeRefOrGetter<EventTarget | null | undefined>;
  readonly when?: KeybindingWhen;
  readonly allowInInput?: boolean;
  readonly capture?: boolean;
  readonly run: (event: KeyboardEvent) => void | boolean | Promise<void | boolean>;
}

export interface KeybindingDefinition extends PlatformKeySpec {
  readonly label: string;
  readonly category?: string;
  readonly target?: MaybeRefOrGetter<EventTarget | null | undefined>;
  readonly when?: KeybindingWhen;
  readonly allowInInput?: boolean;
  readonly capture?: boolean;
  readonly run?: (event: KeyboardEvent) => void | boolean | Promise<void | boolean>;
}

export interface AnonymousKeybinding extends PlatformKeySpec, KeybindingAttachment {}

export interface UseKeybindingsOptions {
  readonly category?: string;
}

export interface KeybindingHandle {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly defaultKey: string;
  readonly key: ComputedRef<string>;
  readonly formatted: ComputedRef<string>;
  readonly ariaKeyshortcuts: ComputedRef<string>;
  readonly isCustomized: ComputedRef<boolean>;
  readonly isDisabled: ComputedRef<boolean>;
  readonly conflicts: ComputedRef<readonly string[]>;
  use(attachment: KeybindingAttachment): void;
}

export interface ResolvedKeybinding {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly key: string;
  readonly defaultKey: string;
  readonly formatted: string;
  readonly ariaKeyshortcuts: string;
  readonly isCustomized: boolean;
  readonly isDisabled: boolean;
  readonly conflicts: readonly string[];
}

interface RegisteredNamedBinding {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly defaultKey: string;
  readonly slot: HookSlot<void, readonly KeybindingAttachment[]>;
}

interface ActiveBindingCandidate {
  readonly attachment: KeybindingAttachment;
  readonly chords: readonly KeyChordPart[];
  readonly depth: number;
  readonly order: number;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.matches("input, textarea, select") || target.isContentEditable;
}

function targetDepth(
  target: MaybeRefOrGetter<EventTarget | null | undefined> | undefined,
  eventTarget: EventTarget | null,
  boundary?: Element | null,
): number | undefined {
  if (!target) return boundary ? undefined : 0;
  const resolved = toValue(target);
  if (!resolved) return undefined;
  if (boundary && (!(resolved instanceof Node) || !boundary.contains(resolved))) return undefined;
  if (!(resolved instanceof Node) || !(eventTarget instanceof Node)) {
    return resolved === eventTarget ? 1 : undefined;
  }
  if (!resolved.contains(eventTarget)) return undefined;
  let depth = 1;
  let current: Node | null = resolved;
  while (current.parentNode) {
    depth++;
    current = current.parentNode;
  }
  return depth;
}

export class UiKeybindingsService {
  private readonly named = shallowReactive(new Map<string, RegisteredNamedBinding>());
  private readonly anonymousSlot = new HookSlot<void, readonly AnonymousKeybinding[]>();
  private readonly suspensionSlot = new HookSlot<EventTarget | null, boolean>();
  private readonly overrides: { overrides: Record<string, string | null> };
  private pendingChordPart: KeyChordPart | undefined;
  private chordTimer: ReturnType<typeof setTimeout> | undefined;

  readonly pendingChord: ShallowRef<string | undefined> = shallowRef(undefined);

  readonly bindings: ComputedRef<readonly ResolvedKeybinding[]> = computed(() => {
    const entries = Array.from(this.named.values());
    const canonicalCounts = new Map<string, string[]>();
    const activeSpecs = new Map<string, string>();

    for (const entry of entries) {
      const override = this.overrides.overrides[entry.id];
      const spec = override === null ? "" : (override ?? entry.defaultKey);
      activeSpecs.set(entry.id, spec);
      if (!spec) continue;
      const canonical = canonicalizeKeybinding(spec);
      if (!canonical) continue;
      const list = canonicalCounts.get(canonical);
      if (list) list.push(entry.id);
      else canonicalCounts.set(canonical, [entry.id]);
    }

    return entries
      .map((entry): ResolvedKeybinding => {
        const override = this.overrides.overrides[entry.id];
        const isDisabled = override === null;
        const key = isDisabled ? "" : (override ?? entry.defaultKey);
        const canonical = key ? canonicalizeKeybinding(key) : "";
        const conflicts = canonical
          ? (canonicalCounts.get(canonical) ?? []).filter((id) => id !== entry.id)
          : [];
        return {
          id: entry.id,
          label: entry.label,
          category: entry.category,
          key,
          defaultKey: entry.defaultKey,
          formatted: key ? formatKeybinding(key) : "",
          ariaKeyshortcuts: key ? formatAriaKeyshortcuts(key) : "",
          isCustomized: override !== undefined,
          isDisabled,
          conflicts,
        };
      })
      .sort((a, b) => {
        const catA = a.category ?? "";
        const catB = b.category ?? "";
        if (catA !== catB) return catA.localeCompare(catB);
        return a.label.localeCompare(b.label);
      });
  });

  private readonly resolvedById: ComputedRef<ReadonlyMap<string, ResolvedKeybinding>> = computed(() => {
    const map = new Map<string, ResolvedKeybinding>();
    for (const item of this.bindings.value) {
      map.set(item.id, item);
    }
    return map;
  });

  constructor() {
    const storage = optionalInject(UiStorageService);
    this.overrides = storage
      ? storage.use(
          "core:ui-keybindings",
          {
            overrides: z.record(z.string(), z.string().nullable()).default({}),
          },
          new CrossTabSync(),
        )
      : shallowReactive({ overrides: {} as Record<string, string | null> });

    if (typeof window !== "undefined") {
      const onCapture = (event: KeyboardEvent) => {
        this.dispatch(event, "capture");
      };
      const onBubble = (event: KeyboardEvent) => {
        this.dispatch(event, "bubble");
      };
      window.addEventListener("keydown", onCapture, { capture: true });
      window.addEventListener("keydown", onBubble, { capture: false });
      onScopeDispose(() => {
        this.clearPendingChord();
        window.removeEventListener("keydown", onCapture, { capture: true });
        window.removeEventListener("keydown", onBubble, { capture: false });
      });
    } else {
      onScopeDispose(() => {
        this.clearPendingChord();
      });
    }
  }

  use<T extends Record<string, KeybindingDefinition>>(
    namespace: string,
    definitions: T,
    options?: UseKeybindingsOptions,
  ): { readonly [K in keyof T]: KeybindingHandle };
  use(binding: AnonymousKeybinding): void;
  use(
    namespaceOrBinding: string | AnonymousKeybinding,
    definitions?: Record<string, KeybindingDefinition>,
    options?: UseKeybindingsOptions,
  ): Record<string, KeybindingHandle> | void {
    if (!getCurrentScope()?.active) {
      throw new Error("UiKeybindingsService.use() requires an active EffectScope");
    }

    if (typeof namespaceOrBinding !== "string") {
      const binding = namespaceOrBinding;
      this.anonymousSlot.use((_, next) => [binding, ...next()]);
      return;
    }

    const namespace = namespaceOrBinding;
    const handles: Record<string, KeybindingHandle> = {};
    const registeredIds: string[] = [];

    for (const [name, def] of Object.entries(definitions)) {
      const id = `${namespace}.${name}`;
      if (this.named.has(id)) {
        throw new Error(`Keybinding '${id}' is already registered`);
      }
      const entry: RegisteredNamedBinding = {
        id,
        label: def.label,
        category: def.category ?? options?.category,
        defaultKey: platformKey(def),
        slot: new HookSlot(),
      };
      this.named.set(id, entry);
      registeredIds.push(id);

      if (def.run) {
        const attachment: KeybindingAttachment = {
          target: def.target,
          when: def.when,
          allowInInput: def.allowInInput,
          capture: def.capture,
          run: def.run,
        };
        entry.slot.use((_, next) => [...next(), attachment]);
      }

      handles[name] = this.createHandle(entry);
    }

    onScopeDispose(() => {
      for (const id of registeredIds) {
        this.named.delete(id);
      }
    });

    return handles;
  }

  useSuspension(target: MaybeRefOrGetter<EventTarget | null | undefined>): void {
    this.suspensionSlot.use((eventTarget, next) => {
      const resolved = toValue(target);
      return (resolved != null && targetDepth(resolved, eventTarget) !== undefined) || next();
    });
  }

  rebind(id: string, key: string): void {
    const entry = this.named.get(id);
    if (entry && canonicalizeKeybinding(key) === canonicalizeKeybinding(entry.defaultKey)) {
      this.reset(id);
      return;
    }
    this.overrides.overrides = { ...this.overrides.overrides, [id]: key };
  }

  disable(id: string): void {
    this.overrides.overrides = { ...this.overrides.overrides, [id]: null };
  }

  reset(id: string): void {
    if (!(id in this.overrides.overrides)) return;
    const next = { ...this.overrides.overrides };
    delete next[id];
    this.overrides.overrides = next;
  }

  resetAll(): void {
    if (!Object.keys(this.overrides.overrides).length) return;
    this.overrides.overrides = {};
  }

  dispatch(event: KeyboardEvent, phase: "capture" | "bubble" = "bubble"): boolean {
    if (event.defaultPrevented || event.isComposing || isModifierKey(event.key)) return false;
    if (this.suspensionSlot.run(event.target, () => false)) {
      this.clearPendingChord();
      return false;
    }

    const inInput = isEditableElement(event.target);
    const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
    const isFunctionKey = /^F\d+$/i.test(event.key);
    const candidates = this.collectCandidates(event.target, phase);

    if (this.pendingChordPart) {
      const first = this.pendingChordPart;
      if (phase === "bubble") {
        this.clearPendingChord();
      }
      for (const candidate of candidates) {
        if (candidate.chords.length !== 2) continue;
        if (!sameKeyChord(candidate.chords[0]!, first)) continue;
        if (!matchesKeyChord(event, candidate.chords[1]!)) continue;
        if (!this.canExecute(candidate.attachment, inInput, hasModifier, isFunctionKey, true)) {
          continue;
        }
        if (candidate.attachment.run(event) === false) continue;
        event.preventDefault();
        if (phase === "capture") event.stopPropagation();
        if (phase === "capture") this.clearPendingChord();
        return true;
      }
      if (phase === "bubble") return false;
    }

    for (const candidate of candidates) {
      if (candidate.chords.length === 2) {
        if (!matchesKeyChord(event, candidate.chords[0]!)) continue;
        if (!this.canExecute(candidate.attachment, inInput, hasModifier, isFunctionKey, false)) {
          continue;
        }
        this.setPendingChord(candidate.chords[0]!, formatKeybinding(eventToChordLabel(event)));
        event.preventDefault();
        if (phase === "capture") event.stopPropagation();
        return true;
      }
      if (candidate.chords.length === 1) {
        if (!matchesKeyChord(event, candidate.chords[0]!)) continue;
        if (!this.canExecute(candidate.attachment, inInput, hasModifier, isFunctionKey, false)) {
          continue;
        }
        if (candidate.attachment.run(event) === false) continue;
        event.preventDefault();
        if (phase === "capture") event.stopPropagation();
        return true;
      }
    }

    return false;
  }

  private collectCandidates(
    eventTarget: EventTarget | null,
    phase: "capture" | "bubble",
  ): ActiveBindingCandidate[] {
    const candidates: ActiveBindingCandidate[] = [];
    let order = 0;
    const modal = eventTarget instanceof Element
      ? eventTarget.closest('dialog:modal, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')
      : undefined;

    for (const binding of this.anonymousSlot.run(undefined, () => [])) {
      if (Boolean(binding.capture) !== (phase === "capture")) continue;
      const depth = targetDepth(binding.target, eventTarget, modal);
      if (depth === undefined) continue;
      const chords = parseKeybinding(platformKey(binding));
      if (!chords.length) continue;
      candidates.push({ attachment: binding, chords, depth, order: order++ });
    }

    for (const entry of this.named.values()) {
      const resolved = this.resolvedById.value.get(entry.id);
      if (!resolved || !resolved.key) continue;
      const chords = parseKeybinding(resolved.key);
      if (!chords.length) continue;
      const attachments = entry.slot.run(undefined, () => []);
      for (const attachment of attachments) {
        if (Boolean(attachment.capture) !== (phase === "capture")) continue;
        const depth = targetDepth(attachment.target, eventTarget, modal);
        if (depth === undefined) continue;
        candidates.push({ attachment, chords, depth, order: order++ });
      }
    }

    return candidates.sort((a, b) => {
      if (a.depth !== b.depth) return b.depth - a.depth;
      return b.order - a.order;
    });
  }

  private canExecute(
    attachment: KeybindingAttachment,
    inInput: boolean,
    hasModifier: boolean,
    isFunctionKey: boolean,
    hasPendingChord: boolean,
  ): boolean {
    if (
      inInput &&
      !attachment.allowInInput &&
      !hasModifier &&
      !isFunctionKey &&
      !hasPendingChord
    ) {
      return false;
    }
    if (attachment.when !== undefined && !toValue(attachment.when)) {
      return false;
    }
    return true;
  }

  private setPendingChord(chord: KeyChordPart, label: string): void {
    this.clearPendingChord();
    this.pendingChordPart = chord;
    this.pendingChord.value = label;
    this.chordTimer = setTimeout(() => {
      this.clearPendingChord();
    }, 1500);
  }

  private clearPendingChord(): void {
    if (this.chordTimer) {
      clearTimeout(this.chordTimer);
      this.chordTimer = undefined;
    }
    this.pendingChordPart = undefined;
    this.pendingChord.value = undefined;
  }

  private createHandle(entry: RegisteredNamedBinding): KeybindingHandle {
    const resolved = computed(() => this.resolvedById.value.get(entry.id));
    return {
      id: entry.id,
      label: entry.label,
      category: entry.category,
      defaultKey: entry.defaultKey,
      key: computed(() => resolved.value?.key ?? entry.defaultKey),
      formatted: computed(() => resolved.value?.formatted ?? formatKeybinding(entry.defaultKey)),
      ariaKeyshortcuts: computed(
        () => resolved.value?.ariaKeyshortcuts ?? formatAriaKeyshortcuts(entry.defaultKey),
      ),
      isCustomized: computed(() => resolved.value?.isCustomized ?? false),
      isDisabled: computed(() => resolved.value?.isDisabled ?? false),
      conflicts: computed(() => resolved.value?.conflicts ?? []),
      use: (attachment: KeybindingAttachment): void => {
        if (!getCurrentScope()?.active) {
          throw new Error("KeybindingHandle.use() requires an active EffectScope");
        }
        entry.slot.use((_, next) => [...next(), attachment]);
      },
    };
  }
}

function eventToChordLabel(event: KeyboardEvent): string {
  const tokens: string[] = [];
  if (event.ctrlKey) tokens.push("ctrl");
  if (event.altKey) tokens.push("alt");
  if (event.shiftKey) tokens.push("shift");
  if (event.metaKey) tokens.push("meta");
  tokens.push(event.key === " " ? "space" : event.key.toLowerCase());
  return tokens.join("+");
}
