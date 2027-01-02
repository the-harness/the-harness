import { brand } from "@harness/brand";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vite-plus/test";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import * as cwd from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as loadedLlm from "../../packages/llm/src/index.ts";
import * as model from "../../packages/model-selection/src/index.ts";
import * as piTools from "../../packages/pi-tools/src/setups.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
type LlmModule = typeof import("../../packages/llm/src/index.ts");
let scope: import("../../packages/di/src/index.ts").Scope;
let tools: import("../../packages/tool-call/src/index.ts").ToolCallService;
let llm: LlmModule;
let root: string;
let callId = 0;

beforeAll(async () => {
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  root = mkdtempSync(join(artifacts, "pi-tools-search-"));
  execFileSync("git", ["init", "--quiet", root]);
  llm = loadedLlm;
  scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(cwd.CwdService, root),
    di.createDescriptor(model.ModelSelectionService, { provider: "mock", model: "mock" }),
    toolCall.ToolCallService,
  ]);
  await scope.ready();
  scope.run(() => {
    piTools.useGrepTool();
    piTools.useFindTool();
  });
  tools = scope.get(toolCall.ToolCallService);
});

afterAll(async () => {
  scope?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
});

function file(path: string, content = "NEEDLE\n"): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), content);
}

async function call(name: "grep" | "find", args: Record<string, unknown>): Promise<string> {
  const [result] = await tools.execute([
    llm.ToolCallBlock.create({
      id: brand<ToolCallId>(`search-${++callId}`),
      name,
      arguments: JSON.stringify(args),
    }),
  ]);
  expect(result!.isError).not.toBe(true);
  return result!.content
    .filter((block): block is InstanceType<LlmModule["TextBlock"]> => block instanceof llm.TextBlock)
    .map((block) => block.text)
    .join("\n");
}

it("PI-032 grep searches hidden files and directories while respecting ignores", async () => {
  file("grep-hidden/.hidden.txt");
  file("grep-hidden/.nested/child.txt");
  file("grep-hidden/ignored.txt");
  file("grep-hidden/.gitignore", "ignored.txt\n");
  const output = await call("grep", { pattern: "NEEDLE", path: "grep-hidden" });
  expect(output).toContain(".hidden.txt:1:NEEDLE");
  expect(output).toContain(".nested/child.txt:1:NEEDLE");
  expect(output).not.toContain("ignored.txt");
});

it("PI-034 grep anchors relative globs at the supplied search directory", async () => {
  file("grep-glob/src/a.ts");
  file("grep-glob/other.ts");
  const output = await call("grep", {
    pattern: "NEEDLE",
    path: "grep-glob",
    glob: "src/**/*.ts",
  });
  expect(output).toContain("src/a.ts:1:NEEDLE");
  expect(output).not.toContain("other.ts");
  expect(await call("grep", { pattern: "NEEDLE", path: "grep-glob/other.ts" })).toContain(
    "1:NEEDLE",
  );
});

it("PI-035 grep ignores ambient ripgrep configuration", async () => {
  file("grep-config/a.txt");
  file("rg-config", "--glob=!*.txt\n");
  vi.stubEnv("RIPGREP_CONFIG_PATH", join(root, "rg-config"));
  onTestFinished(() => vi.unstubAllEnvs());
  expect(await call("grep", { pattern: "NEEDLE", path: "grep-config" })).toContain(
    "a.txt:1:NEEDLE",
  );
});

it("PI-036 find searches hidden directories while respecting ignores", async () => {
  file("find-hidden/.hidden.txt");
  file("find-hidden/.nested/child.txt");
  file("find-hidden/.nested/ignored.txt");
  file("find-hidden/visible.txt");
  file("find-hidden/ignored.txt");
  file("find-hidden/.gitignore", "ignored.txt\n");
  expect(
    (await call("find", { pattern: "*.txt", path: "find-hidden" })).split("\n").sort(),
  ).toEqual([".hidden.txt", ".nested/child.txt", "visible.txt"]);
  expect(await call("find", { pattern: ".nested/*.txt", path: "find-hidden" })).toBe(
    ".nested/child.txt",
  );
});

it("PI-038 find uses smart case for filename globs", async () => {
  file("find-case/UPPER.TXT");
  file("find-case/lower.txt");
  expect(
    (await call("find", { pattern: "*.txt", path: "find-case" })).split("\n").sort(),
  ).toEqual(["UPPER.TXT", "lower.txt"]);
  expect(await call("find", { pattern: "*.TXT", path: "find-case" })).toBe("UPPER.TXT");
});

it.skipIf(process.platform === "win32")("PI-039 find preserves POSIX filename characters", async () => {
  file("find-names/ leading.txt");
  file("find-names/back\\slash.txt");
  expect(
    (await call("find", { pattern: "*.txt", path: "find-names" })).split("\n").sort(),
  ).toEqual([" leading.txt", "back\\slash.txt"]);
});
