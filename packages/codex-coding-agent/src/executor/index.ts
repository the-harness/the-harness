import { useCodexCodeModeExecutor } from "@harness/codex-code-mode/executor";
import { useCodexWorkspace } from "@harness/codex-tools/executor";
import { useExecutorSession } from "@harness/executor-runtime";

export function setup(): void {
  useExecutorSession(() => {
    useCodexCodeModeExecutor(useCodexWorkspace());
  });
}
