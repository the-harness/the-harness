<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: QuickPickRow, CheckboxControl, InputBox, Button
  Adaptation: A choice list attached to the composer, with room for multiline descriptions.
-->
<script setup lang="ts">
import { Button, Notice } from "@harness/ui-components-base";
import type {
  InteractionResult,
  UserInputInteraction,
  UserInputResponse,
} from "./variants.ts";
import { computed, nextTick, reactive, ref, useId } from "vue";

const props = defineProps<{
  request: UserInputInteraction;
  resolve: (result: InteractionResult<UserInputResponse>) => Promise<boolean>;
}>();
const labelId = useId();
const submitting = ref(false);
const error = ref("");
let returnFocus: HTMLElement | undefined;
const otherChoice = -1;
const questions = reactive(props.request.questions.map((question) => ({
  question,
  options: question.options ?? [],
  choice: undefined as number | undefined,
  selected: [] as number[],
  writeIn: false,
  custom: "",
})));

type QuestionDraft = typeof questions[number];

function usesCustom(draft: QuestionDraft): boolean {
  return draft.options.length === 0 ||
    (draft.question.multiSelect ? draft.writeIn : draft.choice === otherChoice);
}

const response = computed<UserInputResponse | undefined>(() => {
  const answers: UserInputResponse["answers"][number][] = [];
  for (const draft of questions) {
    const { question, options, choice } = draft;
    const indices = question.multiSelect ? draft.selected : choice === undefined ? [] : [choice];
    const selected = indices.flatMap((index) => {
      const option = options[index];
      return option ? [option.label] : [];
    });
    const writeIn = usesCustom(draft);
    const custom = writeIn ? draft.custom : undefined;
    if (writeIn ? !custom?.trim() : selected.length === 0) return undefined;
    answers.push({ id: question.id, selected, custom: question.secret ? custom : custom?.trim() });
  }
  return { answers };
});

async function resolve(result: InteractionResult<UserInputResponse>) {
  if (submitting.value) return;
  const previousFocus = document.activeElement;
  submitting.value = true;
  error.value = "";
  if (await props.resolve(result).catch(() => false)) {
    await nextTick();
    if (document.activeElement === document.body && returnFocus?.isConnected) {
      returnFocus.focus({ preventScroll: true });
    }
    return;
  }
  error.value = "Couldn’t send your response. Try again.";
  submitting.value = false;
  await nextTick();
  if (document.activeElement === document.body && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
    previousFocus.focus({ preventScroll: true });
  }
}

function submit() {
  if (response.value) void resolve({ status: "resolved", data: response.value });
}

function onFocusIn(event: FocusEvent) {
  if (event.relatedTarget instanceof HTMLElement && event.relatedTarget !== document.body &&
      !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) returnFocus = event.relatedTarget;
}
</script>

<template>
  <form class="ask-user-card" aria-label="Ask User" @submit.prevent="submit" @focusin="onFocusIn">
    <div class="ask-user-questions">
      <fieldset
        v-for="(draft, index) in questions"
        :key="draft.question.id"
        :disabled="submitting"
        class="ask-user-question"
      >
        <legend>
          <span v-if="draft.question.header" class="ask-user-category">{{ draft.question.header }}</span>
          <span class="ask-user-prompt">{{ draft.question.question }}</span>
        </legend>

        <div
          v-if="draft.options.length"
          class="ask-user-options"
          :class="{ multiple: draft.question.multiSelect }"
        >
          <label v-for="(option, optionIndex) in draft.options" :key="optionIndex" class="ask-user-option">
            <input
              v-if="draft.question.multiSelect"
              v-model="draft.selected"
              class="sr-only"
              type="checkbox"
              :value="optionIndex"
            />
            <input
              v-else
              v-model="draft.choice"
              class="sr-only"
              type="radio"
              :name="`${labelId}-${index}`"
              :value="optionIndex"
            />
            <span class="ask-user-marker" aria-hidden="true"><span class="i-codicon-check" /></span>
            <span class="ask-user-option-copy">
              <span class="ask-user-option-label">{{ option.label }}</span>
              <span v-if="option.description" class="ask-user-description">{{ option.description }}</span>
            </span>
          </label>
          <label v-if="draft.question.allowCustom" class="ask-user-option ask-user-write-in">
            <input v-if="draft.question.multiSelect" v-model="draft.writeIn" class="sr-only" type="checkbox" />
            <input
              v-else
              v-model="draft.choice"
              class="sr-only"
              type="radio"
              :name="`${labelId}-${index}`"
              :value="otherChoice"
            />
            <span class="ask-user-write-in-icon i-codicon-edit" aria-hidden="true" />
            <span class="ask-user-option-copy">Write my own answer</span>
          </label>
        </div>
        <textarea
          v-if="usesCustom(draft) && !draft.question.secret"
          v-model="draft.custom"
          class="ask-user-text"
          :aria-label="draft.question.question"
          autocomplete="off"
          rows="2"
          placeholder="Type your answer"
        />
        <input
          v-else-if="usesCustom(draft)"
          v-model="draft.custom"
          class="ask-user-text"
          type="password"
          :aria-label="draft.question.question"
          autocomplete="off"
          placeholder="Type your answer"
        />
      </fieldset>
    </div>

    <footer class="ask-user-footer">
      <Notice v-if="error" severity="error" class="ask-user-error">{{ error }}</Notice>
      <Button
        class="ask-user-skip"
        variant="text"
        :disabled="submitting"
        @click="resolve({ status: 'cancelled' })"
      >
        Skip
      </Button>
      <Button type="submit" variant="primary" :disabled="submitting || !response">
        {{ questions.length === 1 ? "Submit answer" : "Submit answers" }}
      </Button>
    </footer>
  </form>
</template>

<style scoped>
.ask-user-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: min(48dvh, 420px);
  border: 1px solid var(--control-border);
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  background: var(--bg);
}

.ask-user-questions {
  min-height: 0;
  overflow-y: auto;
  padding: 12px 12px 0;
  scrollbar-color: var(--scrollbar-thumb) transparent;
}

.ask-user-question {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.ask-user-question + .ask-user-question {
  margin-top: 16px;
}

.ask-user-question legend {
  max-width: 100%;
  margin-bottom: 8px;
  padding: 0;
  overflow-wrap: anywhere;
}

.ask-user-category,
.ask-user-description {
  display: block;
  color: var(--muted);
  font-size: 12px;
  line-height: 16px;
}

.ask-user-prompt {
  display: block;
  color: var(--strong);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.ask-user-option {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 4px;
  font-size: 13px;
  line-height: 18px;
  cursor: pointer;
}

.ask-user-option-copy {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ask-user-option-label {
  display: block;
  color: var(--strong);
}

.ask-user-prompt,
.ask-user-option-label,
.ask-user-description {
  white-space: pre-wrap;
  user-select: text;
  -webkit-user-select: text;
}

.ask-user-option:hover:not(:has(input:disabled)) {
  background: var(--hover);
}

.ask-user-option:has(input:checked) {
  background: var(--menu-selection);
}

.ask-user-option:has(input:focus-visible) {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.ask-user-marker,
.ask-user-write-in-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  margin-top: 2px;
}

.ask-user-marker {
  border: 1px solid var(--muted);
  border-radius: 50%;
  color: var(--quick-input-focus-fg);
}

.multiple .ask-user-marker {
  border-radius: 3px;
}

.ask-user-marker > span {
  visibility: hidden;
  font-size: 11px;
}

input:checked ~ .ask-user-marker {
  border-color: var(--contrast-active-border, var(--quick-input-focus-bg));
  background: var(--quick-input-focus-bg);
}

input:checked ~ .ask-user-marker > span {
  visibility: visible;
}

.ask-user-write-in {
  margin-top: 2px;
  color: var(--muted);
}

.ask-user-write-in:is(:hover, :has(input:checked), :has(input:focus-visible)) {
  color: var(--strong);
}

.ask-user-text {
  display: block;
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  color: var(--fg);
  background: var(--input);
  border: 1px solid var(--control-border);
  border-radius: 3px;
  font: inherit;
  resize: vertical;
}

.ask-user-options + .ask-user-text {
  margin-top: 4px;
}

.ask-user-footer {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px 8px;
  padding: 8px 12px;
}

.ask-user-skip {
  color: var(--muted);
}

.ask-user-footer :deep(.primary-button:disabled) {
  opacity: 1;
  color: var(--muted);
  background: var(--hover);
  border-color: var(--control-border);
}

.ask-user-error {
  margin-inline-end: auto;
}
</style>
