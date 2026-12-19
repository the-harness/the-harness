import type { KeybindingHandle } from "@harness/ui-keybindings";
import { shallowRef, type ShallowRef } from "vue";
import type { PromptStashEntry, UiPromptStashService } from "../index.ts";

export const PROMPT_STASH_PANEL_ID = "prompt-stash" as const;

export class PromptStashUiBridge {
  readonly keybinding: ShallowRef<KeybindingHandle | undefined> = shallowRef();
  readonly createRequest: ShallowRef<number> = shallowRef(0);
  readonly stashActiveRequest: ShallowRef<number> = shallowRef(0);
  readonly lastCleared: ShallowRef<readonly PromptStashEntry[] | null> = shallowRef(null);

  requestCreate(): void {
    this.createRequest.value += 1;
  }

  requestStashActive(): void {
    this.stashActiveRequest.value += 1;
  }

  clearWithUndo(stash: UiPromptStashService): void {
    const cleared = stash.clear();
    if (cleared.length > 0) {
      this.lastCleared.value = cleared;
    }
  }

  dismissUndo(): void {
    this.lastCleared.value = null;
  }
}
