import { watch } from "vue";
import { FsService } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import { UiEditorService, type EditorDocument } from "@harness/ui-editor";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

let canonical: EditorDocument;
let aliased: EditorDocument;
const aliasChanges: Array<{ readonly eventPath: string }> = [];
let watchAbort: AbortController | undefined;

async function waitForLocalHarness(gateway: UiGatewayService): Promise<void> {
  const isReady = (): boolean => {
    const defaultId = gateway.defaultHarnessId.value;
    if (!defaultId) return false;
    const meta = gateway.harnesses.value.find((item) => item.harnessId === defaultId);
    return meta?.status === "connected";
  };
  if (isReady()) return;
  await new Promise<void>((resolve) => {
    let done = false;
    let stop: (() => void) | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop?.();
      resolve();
    };
    const timer = setTimeout(finish, 10_000);
    stop = watch(isReady, (ready) => {
      if (ready) finish();
    }, { immediate: true });
    if (done) stop();
  });
}

export async function openWorkingCopies(root: string, alias: string) {
  const scope = appScope();
  const fs = scope.get(FsService);
  const editor = scope.get(UiEditorService);
  await waitForLocalHarness(scope.get(UiGatewayService));
  watchAbort?.abort();
  const rootPath = await resolveAppOsPath(root);
  const aliasPath = await resolveAppOsPath(alias);
  canonical = await editor.openDocument(rootPath.join("canonical.txt"));
  aliased = await editor.openDocument(aliasPath.join("alias.txt"));
  watchAbort = new AbortController();
  void (async () => {
    try {
      for await (const event of fs.watch([{ path: aliased.path, recursive: false }], watchAbort.signal)) {
        if (event.type === "unlink") {
          aliasChanges.push({ eventPath: event.path.display ?? event.path.key });
        }
      }
    } catch {
      // Aborted when re-opened or page closed.
    }
  })();
  // Allow HarnessWatchMux's subscription debounce (50ms) to open the server watch stream before unlinking.
  await new Promise((resolve) => setTimeout(resolve, 250));
  return workingCopies();
}

export function workingCopies() {
  return {
    canonical: canonical.content,
    aliased: aliased.content,
    aliasPath: aliased.displayPath,
    canonicalDeleted: canonical.externalDeleted,
    aliasDeleted: aliased.externalDeleted,
  };
}

export function aliasNotifications() {
  return aliasChanges;
}
