import { UiScmService, type ScmProvider } from "@harness/ui-scm";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { effectScope, shallowRef, type EffectScope } from "vue";
import { activeWorkspaceScope } from "./workspace-scope.ts";

const providers = shallowRef<readonly ScmProvider[]>([]);
const source = () => providers.value;
let first: EffectScope;
let second: EffectScope;
let releaseFirst: () => void;

export function install(): void {
  const scope = activeWorkspaceScope();
  providers.value = [{
    handle: "scope-fixture",
    label: "Native source control",
    inputValue: "",
    inputVisible: false,
    groups: new Map([["changes", { label: "Changes", resources: ["/workspace/scoped-source.ts"] }]]),
  }];
  scope.run(() => {
    first = effectScope();
    second = effectScope();
  });
  const scm = scope.get(UiScmService);
  releaseFirst = first.run(() => scm.registerProviderSource(source))!;
  second.run(() => scm.registerProviderSource(source));
  scope.get(UiSecondarySidebarService).open("changes");
}

export function disposeFirst(): void { first.stop(); }
export function disposeSecond(): void { second.stop(); }
export function updateSource(): void {
  providers.value = providers.value.map((provider) => ({ ...provider, label: "Updated source control" }));
}

export function registerReplacement(): void {
  const scope = activeWorkspaceScope();
  scope.run(() => scope.get(UiScmService).registerProviderSource(source));
  releaseFirst();
}

export function releaseFirstEarly(): void { releaseFirst(); }

export function registerManual(): () => void {
  return activeWorkspaceScope().get(UiScmService).registerProviderSource(source);
}

export function providerListIsReadonly(): boolean {
  return Object.isFrozen(activeWorkspaceScope().get(UiScmService).providers.value);
}
