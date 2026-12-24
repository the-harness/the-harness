<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: QuickPick, QuickPickRow, QuickInputShell, QuickInput, HighlightedLabel. Adaptation: VS Code Classic QuickInput layout (top-centered 600px widget, centered titlebar, header toggle-all/count/OK, message below input, 22px rows with match highlights) with live text input actions, selection and Reka modal focus management. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, getCurrentScope, nextTick, ref, useId, watch } from "vue";
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { useService } from "@harness/ui-di";
import {
  UiQuickInputService,
  type InputValidation,
  type QuickInputRequest,
} from "@harness/ui-quick-input";

const quickInput = useService(UiQuickInputService);
const request = quickInput.activeRequest;
let keyOwner: QuickInputRequest | null | undefined;
let controlKeys = new WeakMap<object, symbol[]>();
function keyedControls<T extends object>(controls: readonly T[]) {
  if (keyOwner !== request.value) {
    keyOwner = request.value;
    controlKeys = new WeakMap();
  }
  const occurrences = new Map<T, number>();
  return controls.map(control => {
    const occurrence = occurrences.get(control) ?? 0;
    occurrences.set(control, occurrence + 1);
    let keys = controlKeys.get(control);
    if (!keys) {
      keys = [];
      controlKeys.set(control, keys);
    }
    return { control, key: keys[occurrence] ??= Symbol() };
  });
}
const live = computed(() => request.value?.kind === "pick" ? request.value.picker : undefined);
const liveText = computed(() => request.value?.kind === "input" ? request.value.textInput : undefined);
const textActions = computed(() => {
  const owner = liveText.value;
  return keyedControls(owner?.state.actions ?? []).map(({ control: action, key }) => ({
    action, key,
    click() { if (liveText.value === owner) owner.interaction.action(action); },
  }));
});
const headerActions = computed(() => textActions.value.filter(({ action }) => !action.placement || action.placement === "header"));
const afterFieldActions = computed(() => textActions.value.filter(({ action }) => action.placement === "after-field"));
const inFieldActions = computed(() => textActions.value.filter(({ action }) => action.placement === "in-field"));
const titleButtons = computed(() => {
  const owner = live.value;
  return keyedControls(owner?.state.buttons ?? []).map(({ control: button, key }) => ({
    button, key,
    click() { if (live.value === owner) owner.interaction.button(button); },
  }));
});
const enabled = computed(() => live.value?.state.enabled ?? liveText.value?.state.enabled ?? true);
const hostScope = getCurrentScope();
const field = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const listId = useId();
const validationId = useId();
const query = ref("");
const inputValue = ref("");
const activeIndex = ref(0);
let pointerSelection = false;
const validationMessage = ref<Exclude<InputValidation, string | undefined>>();
const picked = ref(new Set<number>());
let previousFocus: HTMLElement | undefined;
type InputRequest = Extract<QuickInputRequest, { kind: "input" }>;
let pending: { request: InputRequest; value: string; result: Promise<InputValidation> } | undefined;

const isIOS =
  typeof navigator !== "undefined" &&
  navigator.maxTouchPoints > 0 &&
  /iPhone|iPad|Macintosh/.test(navigator.userAgent);
const ignoreFocusOut = computed(() =>
  request.value?.kind === "pick" ? request.value.options?.ignoreFocusOut : liveText.value?.state.ignoreFocusOut,
);
const keepOpenOnBlur = computed(() => ignoreFocusOut.value === true && !isIOS);

watch(
  () => ignoreFocusOut.value !== undefined && !keepOpenOnBlur.value,
  (dismissOnBlur, _, onCleanup) => {
    if (!dismissOnBlur) return;
    const onBlur = () => quickInput.cancelActive();
    window.addEventListener("blur", onBlur);
    onCleanup(() => window.removeEventListener("blur", onBlur));
  },
  { immediate: true },
);

watch(
  request,
  (req, previous) => {
    if (req && !previous && document.activeElement instanceof HTMLElement) {
      previousFocus = document.activeElement;
    }
    query.value = req?.kind === "pick" ? (req.picker?.state.value ?? "") : "";
    activeIndex.value = 0;
    validationMessage.value = undefined;
    pending = undefined;
    inputValue.value = req?.kind === "input" ? (req.textInput?.state.value ?? req.options?.value ?? "") : "";
    picked.value = new Set(
      req?.kind === "pick" && req.multiple
        ? req.items.flatMap((item, index) => (item.picked && !item.separator ? [index] : []))
        : [],
    );
    if (req)
      void nextTick(() => {
        if (request.value !== req) return;
        field.value?.focus();
        selectText(req);
      });
  },
  { immediate: true },
);

function selectText(owner: QuickInputRequest) {
  if (request.value !== owner) return;
  const selection = owner.kind === "input" ? owner.textInput?.state.selection : undefined;
  if (selection) field.value?.setSelectionRange(selection[0], selection[1]);
  else field.value?.select();
}
watch(enabled, async value => {
  if (!value) return;
  const owner = request.value;
  await nextTick();
  if (!owner || request.value !== owner) return;
  const active = document.activeElement;
  if (active === document.body || active === field.value?.closest('[role="dialog"]') ||
      (active === previousFocus && !keepOpenOnBlur.value)) {
    field.value?.focus();
  }
});
watch(() => liveText.value?.state.value, value => {
  if (value !== undefined) inputValue.value = value;
});
watch(() => liveText.value?.selectionRevision, () => {
  const owner = request.value;
  if (owner?.kind === "input" && owner.textInput) void nextTick(() => selectText(owner));
});
const displayedValidation = computed(() => {
  if (!liveText.value) return validationMessage.value;
  const validation = liveText.value.state.validation;
  return typeof validation === "string"
    ? validation ? { message: validation, severity: "error" as const } : undefined
    : validation;
});
const inputControls = computed(() => {
  const owner = request.value;
  if (owner?.kind !== "input") return;
  return {
    key: Symbol(),
    input(event: Event) {
      if (request.value !== owner || !enabled.value) return;
      const value = (event.target as HTMLInputElement).value;
      inputValue.value = value;
      owner.textInput?.interaction.value(value);
    },
    submit(event: KeyboardEvent) {
      if (event.key === "Enter" && request.value === owner) void submitInput(event);
    },
  };
});

watch(() => live.value?.state.value, value => {
  if (value !== undefined) query.value = value;
});
watch(query, value => {
  if (live.value && value !== live.value.state.value) live.value.interaction.value(value);
});
watch(() => live.value?.state.selectedItems, items => {
  const req = request.value;
  if (items && req?.kind === "pick") picked.value = new Set(items.map(item => req.items.indexOf(item)).filter(index => index >= 0));
}, { immediate: true });
watch(picked, indices => {
  const req = request.value;
  if (req?.kind !== "pick" || !req.picker) return;
  const items = req.items.filter((item, index) => indices.has(index) && !item.separator);
  if (items.length !== req.picker.state.selectedItems.length || items.some((item, index) => item !== req.picker!.state.selectedItems[index])) req.picker.interaction.selection(items);
});

// Return to the retained filter before the dialog's observer handles removed pick controls.
watch(
  request,
  (active, previous) => {
    if (active && previous) field.value?.focus();
  },
  { flush: "post" },
);

function closeAutoFocus(event: Event) {
  event.preventDefault();
  const target = previousFocus;
  const active = document.activeElement;
  const closing = event.target;
  if (active !== document.body && !(closing instanceof HTMLElement && closing.contains(active)))
    return;
  void nextTick(() => {
    if (!request.value && document.activeElement === document.body && target?.isConnected) {
      target.focus();
    }
  });
}

const CODICON_PATTERN = /(?<!\\)\$\(([a-z0-9-]+)(~spin)?\)/gi;

type CodiconToken =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "icon"; readonly icon: string; readonly spin: boolean };

type RenderPart =
  | { readonly kind: "icon"; readonly icon: string; readonly spin: boolean }
  | { readonly kind: "text"; readonly text: string; readonly highlight: boolean };

function parseCodiconText(raw = ""): readonly CodiconToken[] {
  if (!raw.includes("$(")) return raw ? [{ kind: "text", text: raw }] : [];
  const tokens: CodiconToken[] = [];
  let start = 0;
  for (const match of raw.matchAll(CODICON_PATTERN)) {
    const idx = match.index;
    if (idx > start) {
      tokens.push({ kind: "text", text: raw.slice(start, idx).replaceAll("\\$(", "$(") });
    }
    tokens.push({
      kind: "icon",
      icon: `i-codicon-${match[1]!.toLowerCase()}`,
      spin: Boolean(match[2]),
    });
    start = idx + match[0].length;
  }
  if (start < raw.length) {
    tokens.push({ kind: "text", text: raw.slice(start).replaceAll("\\$(", "$(") });
  }
  return tokens;
}

function stripCodicons(raw = ""): string {
  if (!raw.includes("$(")) return raw;
  return parseCodiconText(raw)
    .map((token) => (token.kind === "text" ? token.text : ""))
    .join("")
    .trim();
}

const filteredItems = computed(() => {
  const req = request.value;
  if (!req || req.kind !== "pick") return [];
  const q = query.value.trim().toLowerCase();
  const items = keyedControls(req.items).map(({ control: item, key }, index) => ({ item, key, index, owner: req }));
  const result: typeof items = [];
  let separator: (typeof items)[number] | undefined;
  for (const entry of items) {
    const { item } = entry;
    if (item.separator) {
      separator = entry;
      continue;
    }
    const labelText = stripCodicons(item.label).toLowerCase();
    const descText = item.description ? stripCodicons(item.description).toLowerCase() : "";
    const detailText = item.detail ? stripCodicons(item.detail).toLowerCase() : "";
    if (!(!q || item.alwaysShow || labelText.includes(q) ||
      ((req.options?.matchOnDescription ?? true) && descText.includes(q)) ||
      (req.options?.matchOnDetail && detailText.includes(q)))) continue;
    if (separator) {
      result.push(separator);
      separator = undefined;
    }
    result.push(entry);
  }
  return result;
});
const selectableItems = computed(() => filteredItems.value.filter(({ item }) => !item.separator));
watch([filteredItems, titleButtons, textActions], async () => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !field.value?.closest('[role="dialog"]')?.contains(focused)) return;
  const owner = request.value;
  await nextTick();
  if (request.value === owner && !focused.isConnected &&
      (document.activeElement === document.body || document.activeElement === field.value?.closest('[role="dialog"]'))) {
    field.value?.focus();
  }
});
watch([filteredItems, () => live.value?.state.activeItems], () => {
  const desired = live.value?.state.activeItems[0];
  const index = filteredItems.value.findIndex(({ item }) => item === desired && !item.separator);
  activeIndex.value = index >= 0 ? index : filteredItems.value.findIndex(({ item }) => !item.separator);
  const picker = live.value;
  const item = filteredItems.value[activeIndex.value]?.item;
  if (picker && (item !== picker.state.activeItems[0] || picker.state.activeItems.length > 1)) picker.interaction.active(item ? [item] : []);
}, { immediate: true });
watch(activeIndex, index => {
  const reveal = !pointerSelection;
  pointerSelection = false;
  const owner = request.value;
  const picker = live.value;
  const target = filteredItems.value[index];
  const item = target?.item;
  if (picker && (item !== picker.state.activeItems[0] || picker.state.activeItems.length > 1)) picker.interaction.active(item ? [item] : []);
  if (reveal) void nextTick(() => {
    if (request.value !== owner) return;
    const position = filteredItems.value.findIndex(entry => entry.key === target?.key);
    list.value?.children[position]?.scrollIntoView({ block: "nearest" });
  });
}, { immediate: true });

function activatePointer(index: number) {
  if (!enabled.value || filteredItems.value[index]?.item.separator || activeIndex.value === index) return;
  pointerSelection = true;
  activeIndex.value = index;
}

function selectIndex(event: KeyboardEvent, index: number) {
  const target = filteredItems.value[index];
  activeIndex.value = index;
  const checkbox = event.target instanceof HTMLInputElement && event.target.type === "checkbox";
  const owner = request.value;
  void nextTick(() => {
    if (request.value !== owner) return;
    const position = filteredItems.value.findIndex(entry => entry.key === target?.key);
    if (checkbox && position >= 0) list.value?.children[position]?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
    else field.value?.focus();
  });
}

function moveBoundary(event: KeyboardEvent, last: boolean) {
  if (event.isComposing || event.keyCode === 229 || (!event.ctrlKey && event.target === field.value)) return;
  event.preventDefault();
  if (!enabled.value) return;
  const options = filteredItems.value.flatMap(({ item }, index) => item.separator ? [] : [index]);
  const index = last ? options.at(-1) : options[0];
  if (index !== undefined) selectIndex(event, index);
}

function move(event: KeyboardEvent, delta: number) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  const size = filteredItems.value.length;
  if (!size || !enabled.value) return;
  let index = activeIndex.value;
  for (let count = 0; count < size; count++) {
    index = (index + delta + size) % size;
    if (!filteredItems.value[index]?.item.separator) { selectIndex(event, index); break; }
  }
}

function movePage(event: KeyboardEvent, direction: number) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!enabled.value) return;
  const options = filteredItems.value.flatMap(({ item }, index) => item.separator ? [] : [index]);
  const current = options.indexOf(activeIndex.value);
  const index = options[Math.max(0, Math.min(options.length - 1, current + direction * 8))];
  if (index !== undefined) selectIndex(event, index);
}

function submitPick(event?: KeyboardEvent) {
  if (event?.isComposing || event?.keyCode === 229) return;
  event?.preventDefault();
  const req = request.value;
  if (req?.kind !== "pick" || !enabled.value) return;
  if (req.picker) {
    if (!req.multiple) {
      const item = filteredItems.value[activeIndex.value]?.item;
      if (!item || item.separator) return;
      req.picker.interaction.selection([item]);
    }
    req.picker.interaction.accept();
    return;
  }
  if (req.multiple)
    quickInput.resolveActive(req.items.filter((item, index) => !item.separator && picked.value.has(index)));
  else if (filteredItems.value[activeIndex.value])
    quickInput.resolveActive(filteredItems.value[activeIndex.value]!.item);
}

function submitCheckbox(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement && event.target.type === "checkbox") submitPick(event);
}

type PickRequest = Extract<QuickInputRequest, { kind: "pick" }>;
function acceptPickItem(owner: PickRequest, item: PickRequest["items"][number], event: MouseEvent) {
  if (request.value !== owner || !owner.items.includes(item) || !enabled.value || item.separator) return;
  if (owner.multiple && !(event.target instanceof Element && event.target.closest("label"))) {
    const index = owner.items.indexOf(item);
    const next = new Set(picked.value);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    picked.value = next;
  }
  if (owner.picker) {
    activeIndex.value = filteredItems.value.findIndex(entry => entry.item === item);
    if (!owner.multiple) {
      if (owner.picker.state.activeItems[0] !== item) owner.picker.interaction.active([item]);
      owner.picker.interaction.selection([item]);
      owner.picker.interaction.accept();
    }
  } else if (!owner.multiple) quickInput.resolveActive(item);
}

async function validate(req: InputRequest, value: string): Promise<boolean> {
  if (!req.options?.validateInput) return true;
  if (pending?.request !== req || pending.value !== value) {
    const result = Promise.resolve()
      .then(() => req.options?.validateInput?.(value))
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    pending = { request: req, value, result };
  }
  const validation = pending;
  const result = await validation.result;
  if (
    !hostScope?.active ||
    pending !== validation ||
    request.value !== req ||
    inputValue.value !== value
  ) {
    return false;
  }
  validationMessage.value =
    typeof result === "string"
      ? result
        ? { message: result, severity: "error" }
        : undefined
      : result;
  pending = undefined;
  return validationMessage.value?.severity !== "error";
}

watch(inputValue, (value) => {
  validationMessage.value = undefined;
  pending = undefined;
  const req = request.value;
  if (req?.kind === "input" && req.options?.validateOnChange) void validate(req, value);
});

async function submitInput(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  const req = request.value;
  if (req?.kind !== "input" || !enabled.value) return;
  if (req.textInput) {
    req.textInput.interaction.accept();
    return;
  }
  const value = inputValue.value;
  const valid = await validate(req, value);
  if (valid && hostScope?.active && request.value === req && inputValue.value === value) {
    quickInput.resolveActive(value);
  }
}

const pickControls = computed(() => {
  const owner = request.value;
  if (owner?.kind !== "pick") return;
  return {
    listKey: Symbol(),
    confirm: owner.multiple
      ? {
          key: Symbol(),
          onClick() {
            if (request.value === owner) submitPick();
          },
        }
      : undefined,
  };
});

const allVisiblePicked = computed(() => {
  if (request.value?.kind !== "pick" || !request.value.multiple) return false;
  return (
    selectableItems.value.length > 0 &&
    selectableItems.value.every(({ index }) => picked.value.has(index))
  );
});
const someVisiblePicked = computed(() => selectableItems.value.some(({ index }) => picked.value.has(index)));

function toggleAllVisible(event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  const next = new Set(picked.value);
  for (const { index, item } of filteredItems.value) {
    if (item.separator) continue;
    if (checked) next.add(index);
    else next.delete(index);
  }
  picked.value = next;
  field.value?.focus();
}

function renderCodiconParts(raw: string, search: string): RenderPart[] {
  const tokens = parseCodiconText(raw);
  if (!search) {
    return tokens.map((token) =>
      token.kind === "icon" ? token : { kind: "text", text: token.text, highlight: false },
    );
  }
  const plain = tokens.map((token) => (token.kind === "text" ? token.text : "")).join("");
  const matchStart = plain.toLowerCase().indexOf(search);
  if (matchStart === -1) {
    return tokens.map((token) =>
      token.kind === "icon" ? token : { kind: "text", text: token.text, highlight: false },
    );
  }
  const matchEnd = matchStart + search.length;
  const parts: RenderPart[] = [];
  let offset = 0;
  for (const token of tokens) {
    if (token.kind === "icon") {
      parts.push(token);
      continue;
    }
    const tokenStart = offset;
    const tokenEnd = offset + token.text.length;
    offset = tokenEnd;
    if (tokenEnd <= matchStart || tokenStart >= matchEnd) {
      parts.push({ kind: "text", text: token.text, highlight: false });
      continue;
    }
    const hlStart = Math.max(matchStart, tokenStart) - tokenStart;
    const hlEnd = Math.min(matchEnd, tokenEnd) - tokenStart;
    if (hlStart > 0) {
      parts.push({ kind: "text", text: token.text.slice(0, hlStart), highlight: false });
    }
    if (hlEnd > hlStart) {
      parts.push({ kind: "text", text: token.text.slice(hlStart, hlEnd), highlight: true });
    }
    if (hlEnd < token.text.length) {
      parts.push({ kind: "text", text: token.text.slice(hlEnd), highlight: false });
    }
  }
  return parts;
}

const trimmedQuery = computed(() => query.value.trim().toLowerCase());

const inputMessageText = computed(() => {
  if (request.value?.kind !== "input") return "";
  if (displayedValidation.value) return displayedValidation.value.message;
  const prompt = request.value.options?.prompt;
  return prompt
    ? `${prompt} (Press 'Enter' to confirm or 'Escape' to cancel)`
    : "Press 'Enter' to confirm your input or 'Escape' to cancel";
});
</script>

<template>
  <DialogRoot
    :open="Boolean(request)"
    :modal="ignoreFocusOut === undefined"
    @update:open="
      (open) => {
        if (!open) quickInput.cancelActive();
      }
    "
  >
    <DialogPortal>
      <DialogOverlay class="quick-input-backdrop" />
      <DialogContent
        v-if="request"
        class="quick-input-box"
        :class="{ 'is-text-input': request.kind === 'input' }"
        :aria-describedby="undefined"
        @open-auto-focus.prevent="field?.focus()"
        @close-auto-focus="closeAutoFocus"
        @interact-outside="keepOpenOnBlur && $event.preventDefault()"
        @escape-key-down="
          (event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }
        "
      >
        <div v-if="request.options?.title || live?.state.buttons.length || headerActions.length" class="quick-input-titlebar">
          <DialogTitle class="quick-input-title">
            {{ request.options?.title ?? (request.kind === "pick" ? "Select an item" : "Input") }}
          </DialogTitle>
          <button v-for="({button, click, key}) in titleButtons" :key="key" type="button" class="quick-input-title-action" :title="button.tooltip" :aria-label="button.tooltip ?? button.icon" :disabled="!enabled" @mousedown.prevent @click="click">
            <span :class="button.icon" aria-hidden="true" />
          </button>
          <button v-for="({ action, click, key }) in headerActions" :key="key" type="button" class="quick-input-title-action" :title="action.tooltip" :aria-label="action.tooltip ?? action.icon" :disabled="!enabled" @mousedown.prevent @click="click">
            <span :class="action.icon" aria-hidden="true" />
          </button>
        </div>
        <DialogTitle v-else class="sr-only">
          {{ request.kind === "pick" ? "Select an item" : "Input" }}
        </DialogTitle>

        <div class="quick-input-progress-slot">
          <div v-if="live?.state.busy || liveText?.state.busy" class="quick-input-progress" role="progressbar" aria-label="Loading" />
        </div>
        <template v-if="request.kind === 'pick'">
          <div class="quick-input-header">
            <input
              v-if="request.multiple"
              type="checkbox"
              class="quick-input-check-all"
              :checked="allVisiblePicked"
              :indeterminate="someVisiblePicked && !allVisiblePicked"
              :disabled="!enabled"
              aria-label="Toggle all checkboxes"
              @change="toggleAllVisible"
            />
            <div class="quick-input-and-message">
              <div class="quick-input-filter">
                <input
                  ref="field"
                  v-model="query"
                  :disabled="!enabled"
                  class="quick-input-field"
                  :class="{ 'has-count': request.multiple }"
                  type="text"
                  role="combobox"
                  :aria-expanded="Boolean(selectableItems.length)"
                  aria-autocomplete="list"
                  :aria-controls="selectableItems.length ? listId : undefined"
                  :aria-label="request.options?.title ?? 'Select an item'"
                  :aria-activedescendant="
                    filteredItems[activeIndex]
                      ? `${listId}-${filteredItems[activeIndex]!.index}`
                      : undefined
                  "
                  :placeholder="request.options?.placeHolder ?? 'Type to filter'"
                  autocomplete="off"
                  spellcheck="false"
                  @keydown.down="move($event, 1)"
                  @keydown.up="move($event, -1)"
                  @keydown.page-down="movePage($event, 1)"
                  @keydown.page-up="movePage($event, -1)"
                  @keydown.home="moveBoundary($event, false)"
                  @keydown.end="moveBoundary($event, true)"
                  @keydown.enter="submitPick"
                />
                <div v-if="request.multiple" class="quick-input-count" aria-live="polite">
                  <span class="count-badge">{{ picked.size }} Selected</span>
                </div>
              </div>
            </div>
            <div v-if="pickControls?.confirm" class="quick-input-action">
              <button
                :key="pickControls.confirm.key"
                :disabled="!enabled"
                class="primary-button quick-input-ok"
                type="button"
                :onClick="pickControls.confirm.onClick"
              >
                OK
              </button>
            </div>
          </div>
          <ul
            v-if="selectableItems.length"
            :key="pickControls?.listKey"
            :id="listId"
            ref="list"
            class="quick-input-list"
            :class="{ disabled: !enabled }"
            role="listbox"
            @keydown.enter="submitCheckbox"
            @keydown.down="move($event, 1)"
            @keydown.up="move($event, -1)"
            @keydown.page-down="movePage($event, 1)"
            @keydown.page-up="movePage($event, -1)"
            @keydown.home="moveBoundary($event, false)"
            @keydown.end="moveBoundary($event, true)"
            :aria-label="request.options?.title ?? 'Items'"
            :aria-busy="live?.state.busy || undefined"
            :aria-disabled="!enabled || undefined"
            :aria-multiselectable="request.multiple || undefined"
          >
            <li
              v-for="({ item, index, owner, key }, position) in filteredItems"
              :id="`${listId}-${index}`"
              :key="key"
              :role="item.separator ? 'separator' : 'option'"
              :aria-label="
                item.separator
                  ? undefined
                  : [
                      stripCodicons(item.label),
                      item.description ? stripCodicons(item.description) : '',
                      item.detail ? stripCodicons(item.detail) : '',
                    ]
                      .filter(Boolean)
                      .join(', ')
              "
              :aria-selected="item.separator ? undefined : request.multiple ? picked.has(index) : position === activeIndex"
              class="quick-input-item"
              :class="{
                active: position === activeIndex && !item.separator,
                'has-detail': Boolean(item.detail) && !item.separator,
                separator: item.separator,
                'is-divider': item.separator && !item.label?.trim(),
              }"
              @mousemove="activatePointer(position)"
              @click="acceptPickItem(owner, item, $event)"
            >
              <template v-if="item.separator">
                <span v-if="item.label?.trim()" class="quick-input-separator-label">
                  <template
                    v-for="(part, partIndex) in renderCodiconParts(item.label, '')"
                    :key="partIndex"
                  >
                    <span
                      v-if="part.kind === 'icon'"
                      :class="['quick-input-codicon', part.icon, { 'is-spin': part.spin }]"
                      aria-hidden="true"
                    />
                    <template v-else>{{ part.text }}</template>
                  </template>
                </span>
              </template>
              <template v-else>
                <label class="quick-input-row">
                  <input
                    v-if="request.multiple"
                    v-model="picked"
                    :disabled="!enabled"
                    type="checkbox"
                    :value="index"
                    :aria-label="
                      item.description
                        ? `${stripCodicons(item.label)} ${stripCodicons(item.description)}`
                        : stripCodicons(item.label)
                    "
                    @focus="activeIndex = position"
                  />
                  <span class="quick-input-text">
                    <span class="quick-input-line">
                      <span
                        class="quick-input-label"
                        :class="{ 'has-description': item.description }"
                        :title="stripCodicons(item.label)"
                      >
                        <template
                          v-for="(part, partIndex) in renderCodiconParts(item.label, trimmedQuery)"
                          :key="partIndex"
                        >
                          <span
                            v-if="part.kind === 'icon'"
                            :class="['quick-input-codicon', part.icon, { 'is-spin': part.spin }]"
                            aria-hidden="true"
                          />
                          <span v-else-if="part.highlight" class="highlight">{{ part.text }}</span>
                          <template v-else>{{ part.text }}</template>
                        </template>
                      </span>
                      <span
                        v-if="item.description"
                        class="quick-input-desc"
                        :title="stripCodicons(item.description)"
                      >
                        <template
                          v-for="(part, partIndex) in renderCodiconParts(
                            item.description,
                            (request.options?.matchOnDescription ?? true) ? trimmedQuery : '',
                          )"
                          :key="partIndex"
                        >
                          <span
                            v-if="part.kind === 'icon'"
                            :class="['quick-input-codicon', part.icon, { 'is-spin': part.spin }]"
                            aria-hidden="true"
                          />
                          <span v-else-if="part.highlight" class="highlight">{{ part.text }}</span>
                          <template v-else>{{ part.text }}</template>
                        </template>
                      </span>
                    </span>
                    <span
                      v-if="item.detail"
                      class="quick-input-desc quick-input-detail"
                      :title="stripCodicons(item.detail)"
                    >
                      <template
                        v-for="(part, partIndex) in renderCodiconParts(
                          item.detail,
                          request.options?.matchOnDetail ? trimmedQuery : '',
                        )"
                        :key="partIndex"
                      >
                        <span
                          v-if="part.kind === 'icon'"
                          :class="['quick-input-codicon', part.icon, { 'is-spin': part.spin }]"
                          aria-hidden="true"
                        />
                        <span v-else-if="part.highlight" class="highlight">{{ part.text }}</span>
                        <template v-else>{{ part.text }}</template>
                      </template>
                    </span>
                  </span>
                </label>
                <div v-if="owner.picker && item.buttons?.length" class="quick-input-item-actions">
                  <button
                    v-for="({ control: button, key }) in keyedControls(item.buttons)"
                    :key="key"
                    class="quick-input-title-action"
                    type="button"
                    :title="button.tooltip"
                    :aria-label="button.tooltip ?? button.icon"
                    :disabled="!enabled"
                    @focus="activeIndex = position"
                    @mousedown.prevent
                    @click.stop="request === owner && owner.picker.interaction.itemButton(item, button)"
                  >
                    <span :class="button.icon" aria-hidden="true" />
                  </button>
                </div>
              </template>
            </li>
          </ul>
          <p v-else class="quick-input-empty" role="status">
            {{ live?.state.busy ? "Loading…" : "No matching items" }}
          </p>
        </template>

        <template v-else>
          <div class="quick-input-header">
            <div class="quick-input-and-message">
              <div class="quick-input-filter">
                <input
                  :key="inputControls?.key"
                  ref="field"
                  :value="inputValue"
                  :disabled="!enabled"
                  class="quick-input-field"
                  :class="displayedValidation ? `validation-${displayedValidation.severity}` : undefined"
                  :style="inFieldActions.length ? { paddingRight: `${inFieldActions.length * 24 + 6}px` } : undefined"
                  :type="request.options?.password ? 'password' : 'text'"
                  :aria-label="request.options?.title ?? request.options?.prompt ?? 'Input'"
                  :aria-invalid="displayedValidation?.severity === 'error' || undefined"
                  :aria-describedby="validationId"
                  :placeholder="request.options?.placeHolder"
                  :onInput="inputControls?.input"
                  :onKeydown="inputControls?.submit"
                />
                <div v-if="inFieldActions.length" class="quick-input-field-actions">
                  <button v-for="({ action, click, key }) in inFieldActions" :key="key" type="button" class="quick-input-title-action" :title="action.tooltip" :aria-label="action.tooltip ?? action.icon" :disabled="!enabled" @mousedown.prevent @click="click">
                    <span :class="action.icon" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <p :id="validationId" role="status" class="quick-input-message" :class="displayedValidation ? `validation-${displayedValidation.severity}` : undefined">
                {{ inputMessageText }}
              </p>
            </div>
            <div v-if="afterFieldActions.length" class="quick-input-inline-actions">
              <button v-for="({ action, click, key }) in afterFieldActions" :key="key" type="button" class="quick-input-title-action" :title="action.tooltip" :aria-label="action.tooltip ?? action.icon" :disabled="!enabled" @mousedown.prevent @click="click">
                <span :class="action.icon" aria-hidden="true" />
              </button>
            </div>
          </div>
        </template>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.quick-input-field-actions { position: absolute; right: 3px; top: 0; bottom: 0; display: flex; align-items: center; }
.quick-input-field-actions .quick-input-title-action { padding: 3px; }
.quick-input-inline-actions { display: flex; flex: none; margin-left: 6px; }
.quick-input-title-action { border: 0; background: transparent; color: inherit; padding: 4px; display: flex; cursor: pointer; }
.quick-input-title-action span { width: 16px; height: 16px; }
.quick-input-progress-slot {
  position: relative;
  height: 0;
  flex: none;
}
.quick-input-progress {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
  z-index: 1;
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}
.quick-input-progress::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -40%;
  width: 40%;
  background: var(--accent);
  animation: quick-input-busy 1.2s ease-in-out infinite;
}
@keyframes quick-input-busy {
  from { left: -40%; }
  to { left: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .quick-input-progress::after {
    animation: none;
    left: 30%;
  }
}
.quick-input-list.disabled { pointer-events: none; }
.quick-input-list.disabled .quick-input-item:not(.active) { opacity: 0.45; }
.quick-input-item.separator {
  border-top: 1px solid var(--border);
  color: var(--muted);
  cursor: default;
  border-radius: 0;
}
.quick-input-item.separator:first-child {
  border-top: none;
}
.quick-input-item.separator.is-divider {
  min-height: 0;
  height: 0;
  padding: 0;
  margin: 3px 6px;
}
.quick-input-item.separator.is-divider:first-child {
  display: none;
}
.quick-input-item.separator:not(.is-divider) {
  min-height: 0;
  padding: 4px 6px 2px;
  font-size: 12px;
  font-weight: 600;
  line-height: 16px;
}
.quick-input-separator-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.quick-input-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1500;
  background: transparent;
}

.quick-input-box {
  position: fixed;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 1501;
  display: flex;
  flex-direction: column;
  width: 600px;
  max-width: calc(100vw - 30px);
  max-height: calc(100dvh - 12px);
  overflow: hidden;
  background: var(--raised);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0;
  box-shadow: 0 10px 45px var(--shadow);
}

.quick-input-titlebar {
  display: flex;
  align-items: center;
  flex: none;
  background: color-mix(in srgb, var(--strong) 7%, var(--raised));
  border-top-left-radius: 5px;
  border-top-right-radius: 5px;
}

.quick-input-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 3px 8px;
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.quick-input-header {
  display: flex;
  align-items: flex-start;
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 6px 4px 6px;
}

.quick-input-box.is-text-input .quick-input-header {
  flex-shrink: 1;
  min-height: 0;
  overflow-y: auto;
}

.quick-input-check-all {
  flex: none;
  align-self: flex-start;
  width: 14px;
  height: 14px;
  margin: 5px 5px 0 6px;
}

.quick-input-and-message {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  position: relative;
}

.quick-input-filter {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
}

.quick-input-field {
  flex: 1;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 3px 6px;
  font-size: 13px;
  line-height: 18px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
}

.quick-input-field.has-count {
  padding-right: 78px;
}

.quick-input-field:focus {
  border-color: var(--selection-border);
  outline: none;
}

.quick-input-field.validation-error {
  border-color: var(--error-border);
}

.quick-input-field.validation-warning {
  border-color: var(--warning-fg);
}

.quick-input-field.validation-info {
  border-color: var(--selection-border);
}

.quick-input-count {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  pointer-events: none;
}

.quick-input-count .count-badge {
  border-radius: 2px;
  padding: 2px 4px;
  min-height: auto;
  height: auto;
  line-height: 12px;
}

.quick-input-action {
  flex: none;
  margin-left: 6px;
}

.quick-input-ok {
  height: 26px;
  padding: 0 10px;
}

.quick-input-message {
  margin: 0;
  padding: 4px 5px 2px;
  font-size: 12px;
  line-height: 17px;
  color: var(--muted);
  overflow-wrap: break-word;
  white-space: pre-wrap;
  user-select: text;
  -webkit-user-select: text;
}

.quick-input-message.validation-error,
.quick-input-message.validation-warning,
.quick-input-message.validation-info {
  margin-top: -1px;
  padding: 4px 6px;
  border-bottom-left-radius: 3px;
  border-bottom-right-radius: 3px;
}

.quick-input-message.validation-error {
  background: var(--error-bg);
  border: 1px solid var(--error-border);
  color: var(--error-fg);
}

.quick-input-message.validation-warning {
  background: var(--warning-bg);
  border: 1px solid var(--warning-fg);
  color: var(--fg);
}

.quick-input-message.validation-info {
  background: var(--raised);
  border: 1px solid var(--selection-border);
  color: var(--fg);
}

.quick-input-list {
  min-height: 0;
  list-style: none;
  margin: 0;
  padding: 0 6px 6px;
  max-height: min(440px, calc(100dvh - 100px));
  overflow-y: auto;
}

.quick-input-item {
  display: flex;
  align-items: center;
  padding: 0 6px;
  min-height: 22px;
  cursor: pointer;
  border-radius: 3px;
  font-size: 13px;
}

.quick-input-item-actions {
  display: flex;
  flex: none;
  align-items: center;
  margin-left: 6px;
}

.quick-input-item.has-detail {
  padding: 2px 6px;
}

.quick-input-item:not(.separator):hover:not(.active) {
  background: var(--hover);
}

.quick-input-item.active {
  background: var(--quick-input-focus-bg);
  color: var(--quick-input-focus-fg);
  outline: 1px solid var(--contrast-active-border, transparent);
  outline-offset: -1px;
}

.quick-input-row {
  display: flex;
  flex: 1;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  width: 100%;
  cursor: inherit;
}

.quick-input-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  line-height: 22px;
}

.quick-input-row > input {
  flex: none;
  width: 14px;
  height: 14px;
  margin: 4px 0 0;
}

.quick-input-text {
  min-width: 0;
  flex: 1;
}

.quick-input-label {
  flex: 0 1 auto;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.quick-input-label.has-description {
  max-width: 75%;
}

.quick-input-desc {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--muted);
}

.quick-input-detail {
  display: block;
  line-height: 16px;
  padding-bottom: 2px;
}

.quick-input-item.active .quick-input-desc {
  color: inherit;
  opacity: 0.85;
}

.quick-input-codicon {
  display: inline-block;
  width: 14px;
  height: 14px;
  font-size: 14px;
  vertical-align: -2px;
  flex: none;
}

.quick-input-desc .quick-input-codicon {
  width: 12px;
  height: 12px;
  font-size: 12px;
  vertical-align: -2px;
}

.quick-input-codicon.is-spin {
  animation: quick-input-spin 1.5s linear infinite;
}

@keyframes quick-input-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .quick-input-codicon.is-spin {
    animation: none;
  }
}

.highlight {
  font-weight: 700;
  color: var(--accent);
}

.quick-input-item.active .highlight {
  color: var(--quick-input-focus-fg);
}

.quick-input-empty {
  margin: 0;
  padding: 2px 12px 6px;
  font-size: 13px;
  line-height: 22px;
  color: var(--muted);
}
</style>
