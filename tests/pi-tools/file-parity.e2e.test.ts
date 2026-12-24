import { brand } from "@harness/brand";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type CwdModule = typeof import("../../packages/cwd/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type FsNodeModule = typeof import("../../packages/fs-node/src/index.ts");
type FsNodeSetupsModule = typeof import("../../packages/fs-node/src/setups.ts");
type HarnessIdentityModule = typeof import("../../packages/harness-identity/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");
type PiToolsModule = typeof import("../../packages/pi-tools/src/setups.ts");

let modules: HarnessModules;
let scope: import("../../packages/di/src/index.ts").Scope;
let tools: import("../../packages/tool-call/src/index.ts").ToolCallService;
let llm: LlmModule;
let root: string;
let callId = 0;

beforeAll(async () => {
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  root = mkdtempSync(join(artifacts, "pi-tools-files-"));
  execFileSync("git", ["init", "--quiet", root]);
  modules = await createHarnessModules();
  const [di, cwd, fs, fsNode, fsNodeSetups, identity, sqlite, toolCall, loadedLlm, piTools] = await Promise.all([
    modules.load<DiModule>("/packages/di/src/index.ts"),
    modules.load<CwdModule>("/packages/cwd/src/index.ts"),
    modules.load<FsModule>("/packages/fs/src/index.ts"),
    modules.load<FsNodeModule>("/packages/fs-node/src/index.ts"),
    modules.load<FsNodeSetupsModule>("/packages/fs-node/src/setups.ts"),
    modules.load<HarnessIdentityModule>("/packages/harness-identity/src/index.ts"),
    modules.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    modules.load<ToolCallModule>("/packages/tool-call/src/index.ts"),
    modules.load<LlmModule>("/packages/llm/src/index.ts"),
    modules.load<PiToolsModule>("/packages/pi-tools/src/setups.ts"),
  ]);
  llm = loadedLlm;
  scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    identity.HarnessIdentityService,
    fsNode.NodeFsService,
    fs.FsService,
    di.createDescriptor(cwd.CwdService, root),
    toolCall.ToolCallService,
  ]);
  await scope.ready();
  scope.setup(() => {
    fsNodeSetups.useLocalOsFsProvider();
    piTools.useReadTool();
    piTools.useEditTool();
    piTools.useWriteTool();
    piTools.useLsTool();
    piTools.useGrepTool();
    piTools.useFindTool();
  });
  tools = scope.get(toolCall.ToolCallService);
});

afterAll(async () => {
  scope?.dispose();
  await modules?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>) {
  const [result] = await tools.execute([
    llm.ToolCallBlock.create({
      id: brand<ToolCallId>(`file-${++callId}`),
      name,
      arguments: JSON.stringify(args),
    }),
  ]);
  expect(result!.isError).not.toBe(true);
  return result!;
}

it("PI-025 read attaches an extensionless image and follows its signature over a wrong extension", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=",
    "base64",
  );
  for (const path of ["image-without-extension", "image.jpg"]) {
    writeFileSync(join(root, path), png);
    const result = await call("read", { path });
    const image = result.content.find((block) => block instanceof llm.ImageBlock);
    expect(image).toBeInstanceOf(llm.ImageBlock);
    expect(image).toMatchObject({ mimeType: "image/png", data: png.toString("base64") });
  }
  writeFileSync(join(root, "ordinary-text.png"), "ordinary text\n");
  const text = await call("read", { path: "ordinary-text.png" });
  expect(llm.extractText(text.content)).toBe("ordinary text\n");
  expect(text.content.some((block) => block instanceof llm.ImageBlock)).toBe(false);
});

it("PI-025 read distinguishes BMP pixels from ordinary BM-prefixed text", async () => {
  const bmp = Buffer.alloc(58);
  bmp.write("BM");
  bmp.writeUInt32LE(58, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(1, 18);
  bmp.writeInt32LE(1, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  writeFileSync(join(root, "bmp-without-extension"), bmp);
  expect((await call("read", { path: "bmp-without-extension" })).content.at(-1))
    .toMatchObject({ mimeType: "image/bmp" });
  writeFileSync(join(root, "notes.txt"), "BM25 search ranking is an example.\n");
  expect(llm.extractText((await call("read", { path: "notes.txt" })).content))
    .toBe("BM25 search ranking is an example.\n");
});

it("PI-027 all file tools accept percent-encoded file URLs and an optional @ prefix", async () => {
  const directory = join(root, "url directory #1");
  const path = join(directory, "content #1.txt");
  const url = pathToFileURL(path).href;
  const directoryUrl = pathToFileURL(directory).href;
  await call("write", { path: url, content: "alpha\nbeta\n" });
  expect(llm.extractText((await call("read", { path: `@${url}` })).content)).toBe("alpha\nbeta\n");
  await call("edit", { path: url, edits: [{ oldText: "beta", newText: "BETA" }] });
  expect(readFileSync(path, "utf-8")).toBe("alpha\nBETA\n");
  expect(llm.extractText((await call("ls", { path: directoryUrl })).content)).toBe("content #1.txt");
  expect(llm.extractText((await call("grep", { path: directoryUrl, pattern: "BETA" })).content))
    .toContain("content #1.txt:2:BETA");
  expect(llm.extractText((await call("find", { path: directoryUrl, pattern: "*.txt" })).content))
    .toBe("content #1.txt");
  writeFileSync(join(root, "file:literal.txt"), "literal filename");
  expect(llm.extractText((await call("read", { path: "file:literal.txt" })).content))
    .toBe("literal filename");
});

it.each([
  [{ oldText: "alpha", newText: "ALPHA" }],
  JSON.stringify({ oldText: "alpha", newText: "ALPHA" }),
])("PI-030 edit accepts a single object or JSON object: %j", async (edits) => {
  const path = "single-edit.txt";
  writeFileSync(join(root, path), "alpha\n");
  await call("edit", { path, edits });
  expect(readFileSync(join(root, path), "utf-8")).toBe("ALPHA\n");
});

it("PI-030 edit appends the legacy replacement to an existing edits array", async () => {
  const path = "legacy-edit.txt";
  writeFileSync(join(root, path), "alpha\nbeta\n");
  const result = await call("edit", {
    path,
    edits: [{ oldText: "alpha", newText: "ALPHA" }],
    oldText: "beta",
    newText: "BETA",
  });
  expect(llm.extractText(result.content)).toContain("Successfully replaced 2 block(s)");
  expect(readFileSync(join(root, path), "utf-8")).toBe("ALPHA\nBETA\n");
});
