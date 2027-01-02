import { brand } from "@harness/brand";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import * as context from "../../packages/context/src/index.ts";
import * as cwdModule from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as bash from "../../packages/pi-tools/src/setups.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
it("reports Bash output while the process is running and keeps the final exit status", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "harness-bash-output-"));
  try {

    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      linkedTree.LinkedTree,
      context.Context,
      di.createDescriptor(cwdModule.CwdService, cwd),
      modelSelection.ModelSelectionService,
      toolCall.ToolCallService,
    ]);
    scope.get(modelSelection.ModelSelectionService).select("mock");
    try {
      scope.setup(() => bash.useBashTool());
      await scope.ready();
      await writeFile(
        join(cwd, "script.cjs"),
        `const fs = require("node:fs");
process.stdout.write("first\\n");
const timer = setInterval(() => {
  if (!fs.existsSync("release")) return;
  clearInterval(timer);
  process.stderr.write("second\\n");
  process.exitCode = 7;
}, 10);
`,
      );
      const service = scope.get(toolCall.ToolCallService);
      const firstOutput = Promise.withResolvers<string>();
      let output = "";
      const chunks: string[] = [];
      scope.run(() => {
        service.hooks.streamOutput.use(({ delta }, next) => {
          chunks.push(delta);
          return next();
        });
        service.hooks.streamOutput.use(({ callId, delta }, next) => {
          if (callId === "bash-call") {
            output += delta;
            if (output.includes("\n")) firstOutput.resolve(output);
          }
          return next();
        });
      });
      const finished = service.execute([
        llm.ToolCallBlock.create({
          id: brand<ToolCallId>("bash-call"),
          name: "bash",
          arguments: JSON.stringify({ command: "node script.cjs", timeout: 4 }),
        }),
      ]);
      try {
        const first = await Promise.race([
          firstOutput.promise,
          finished.then(() => "process finished"),
        ]);
        expect(first).toBe("first\n");
        await writeFile(join(cwd, "release"), "");
        const [result] = await finished;
        expect(output).toBe("first\nsecond\n");
        expect(chunks.join("")).toBe(output);
        expect(result?.isError).toBe(true);
        expect(llm.extractText(result!.content)).toContain("Command exited with code 7");
      } finally {
        await writeFile(join(cwd, "release"), "");
        await finished;
      }
    } finally {
      scope.dispose();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
