import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h, type App } from "vue";

const scope = createRootScope();
scope.provide(UiQuickInputService);
const quickInput = scope.get(UiQuickInputService);
const inputs = new Map<string, Promise<string | undefined>>();
let modal: App | undefined;
let validation: ReturnType<typeof Promise.withResolvers<undefined>> | undefined;

export function mountModal(): void {
  modal = createApp({
    setup() {
      provideScope(scope);
      return () => h(QuickInputModal);
    },
  });
  modal.mount("#app");
}

export function unmountModal(): void {
  modal?.unmount();
  modal = undefined;
}

export function showInput(title: string, value: string, holdValidation = false): void {
  const validateInput = holdValidation
    ? (submitted: string) => {
        if (submitted !== value) return;
        validation = Promise.withResolvers<undefined>();
        return validation.promise;
      }
    : undefined;
  inputs.set(title, quickInput.showInputBox({ title, value, validateInput }));
}

export function inputResult(title: string): Promise<string | undefined> {
  const result = inputs.get(title);
  if (!result) throw new Error(`Missing input request: ${title}`);
  return result;
}

export function validationPending(): boolean {
  return validation !== undefined;
}

export async function releaseValidation(): Promise<boolean> {
  if (!validation) throw new Error("Validation has not started");
  validation.resolve(undefined);
  validation = undefined;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return quickInput.activeRequest.value !== null;
}
