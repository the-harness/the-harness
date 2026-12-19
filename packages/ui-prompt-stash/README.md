```ts
// @harness/ui-prompt-stash
interface PromptStashEntry {
  readonly id: string;
  readonly blocks: readonly ContentBlock[]; // stashed prompt content blocks (text and images)
  readonly text: string; // extracted text content
  readonly imageCount: number; // number of attached ImageBlocks
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly pinned: boolean;
}

class UiPromptStashService {
  readonly entries: ComputedRef<readonly PromptStashEntry[]>; // pinned first, then newest updated first
  readonly count: ComputedRef<number>;
  push(input: string | readonly ContentBlock[]): PromptStashEntry | undefined; // stash non-empty prompt; evicts oldest unpinned when over cap
  update(id: string, input: string | readonly ContentBlock[]): PromptStashEntry | undefined; // update entry content; removes if empty
  togglePin(id: string): void;
  take(id: string): PromptStashEntry | undefined; // remove and return entry
  pop(): PromptStashEntry | undefined; // remove and return top entry
  remove(id: string): void;
  restore(entries: readonly PromptStashEntry[]): void; // restore previously removed/cleared entries
  clear(): readonly PromptStashEntry[]; // remove all entries and return cleared snapshot
}

function mergeStashIntoDraft(
  currentDraft: readonly ContentBlock[],
  stashBlocks: readonly ContentBlock[],
): readonly ContentBlock[]; // merge stashed blocks into composer draft (joins text with \n\n and deduplicates images)

// @harness/ui-prompt-stash/ui
const PromptStashPanel: Component; // VS Code-style secondary sidebar panel for managing global stashed prompts
const PromptStashToolbarSlot: Component; // Composer toolbar stash button, count badge, and Mod+S handler

// @harness/ui-prompt-stash/workbench
const PROMPT_STASH_PANEL_ID: "prompt-stash";
const usePromptStashPanel: () => void; // register right-sidebar Prompt Stash panel
const usePromptStashComposerSlot: () => void; // register composer toolbar slot
const usePromptStashCommands: () => void; // register workbench commands and keybinding definition
const usePromptStash: () => void; // register panel, composer slot, commands, and keybinding together
```
