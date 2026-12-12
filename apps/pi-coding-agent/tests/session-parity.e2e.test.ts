import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { RpcClient, SessionManager } from "@earendil-works/pi-coding-agent";
import { Context } from "@harness/context";
import { createDescriptor, Scope } from "@harness/di";
import { LinkedTree } from "@harness/linked-tree";
import { TextBlock, UserMessage } from "@harness/llm";
import { SqliteService } from "@harness/sqlite";
import { expect, it } from "vite-plus/test";
import { createSessionCatalog, initializeSessionCatalog } from "../src/session-catalog.ts";

it("searches inactive branches and continues the most recently renamed session", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-session-catalog-parity-"));
  const database = join(temp, "harness.sqlite");
  const root = Scope.createRoot();
  root.provideAll([LinkedTree, createDescriptor(SqliteService, { path: database })]);
  const sqlite = root.get(SqliteService);
  const scope = root.createChild({ id: "active-branch" });
  try {
    await initializeSessionCatalog(sqlite, database);
    scope.provide(Context);
    await scope.ready();
    const context = scope.get(Context);
    context.pending.messages.push(UserMessage.create({ content: [TextBlock.create({ text: "ACTIVE" })] }));
    context.pending.messages.push(UserMessage.create({ content: [TextBlock.create({ text: "CURRENT" })] }));
    context.batch();
    scope.dispose();
    const transcript = SessionManager.inMemory(temp);
    const first = transcript.appendMessage({ role: "user", content: "ACTIVE", timestamp: 1_000 });
    transcript.appendMessage({ role: "user", content: "ABANDONED", timestamp: 2_000 });
    transcript.branch(first);
    transcript.appendMessage({ role: "user", content: "CURRENT", timestamp: 3_000 });
    const catalog = createSessionCatalog(root, database);
    for (const id of ["older", "newer"]) {
      await catalog.remember({ id, cwd: temp, createdAt: 1_000, provider: "fake", model: "echo", thinking: undefined });
    }
    await catalog.saveTree("older", {
      branchId: "active-branch", leafId: transcript.getLeafId(), entries: transcript.getEntries(),
      nativeToPi: [], checkpoints: [], importedEntryIds: [],
    });
    sqlite.write("UPDATE pi_cli_sessions SET updated_at = CASE id WHEN 'older' THEN 1000 ELSE 2000 END");
    await sqlite.flush();
    expect((await catalog.latest(temp))?.id).toBe("newer");
    await catalog.rename("older", "Renamed");
    expect((await catalog.latest(temp))?.id).toBe("older");
    const info = (await catalog.list(temp)).find(({ id }) => id === "older");
    expect(info?.allMessagesText).toBe("ACTIVE ABANDONED CURRENT");
    expect(info?.firstMessage).toBe("ACTIVE");
  } finally {
    scope.dispose();
    root.dispose();
    await sqlite.close();
    rmSync(temp, { recursive: true, force: true });
  }
});

it("forks without false duplicates and preserves entry identities, labels, and RPC session references", { timeout: 90_000 }, async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-session-runtime-parity-"));
  const build = join(temp, "dist");
  const cliPath = process.env.HARNESS_PI_CLI_PATH ?? join(build, "cli.js");
  const sessions = join(temp, "sessions");
  const database = join(sessions, "harness.sqlite");
  const agent = join(temp, "agent");
  const project = join(temp, "other-project");
  const source = join(temp, "source.jsonl");
  const clients: RpcClient[] = [];
  try {
    mkdirSync(agent);
    mkdirSync(project);
    symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
    writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fake: {
      baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "fixture-only",
      models: [{ id: "echo", name: "Echo", reasoning: false, input: ["text"], contextWindow: 100_000,
        maxTokens: 1_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    } } }));
    const transcript = SessionManager.inMemory(temp, { id: "source" });
    const first = transcript.appendMessage({ role: "user", content: "FIRST", timestamp: 1_000 });
    const second = transcript.appendMessage({ role: "user", content: "SECOND", timestamp: 2_000 });
    transcript.appendLabelChange(first, "BOOKMARK");
    writeFileSync(source, [transcript.getHeader(), ...transcript.getEntries()].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    if (!process.env.HARNESS_PI_CLI_PATH) {
      execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", build]);
    }
    const env = { ...process.env, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1" };
    const args = ["--offline", "--approve", "--no-extensions", "--no-mcp", "--no-tools", "--no-skills",
      "--no-context-files", "--session-dir", sessions, "--model", "fake/echo"];
    const client = new RpcClient({ cliPath, cwd: temp, env,
      args: [...args, "--fork", source, "--session-id", "source-copy"] });
    clients.push(client);
    await client.start();
    const original = await client.getState();
    expect(original).toMatchObject({ sessionId: "source-copy", sessionFile: `${database}#source-copy` });
    expect(await client.clone()).toEqual({ cancelled: false });
    expect((await client.getState()).sessionId).not.toBe(original.sessionId);
    let entries = (await client.getEntries()).entries;
    expect(entries).toContainEqual(expect.objectContaining({ id: first, type: "message" }));
    expect(entries).toContainEqual(expect.objectContaining({ type: "label", targetId: first, label: "BOOKMARK" }));
    expect(await client.fork(second)).toMatchObject({ cancelled: false });
    entries = (await client.getEntries()).entries;
    expect(entries).toContainEqual(expect.objectContaining({ id: first, type: "message" }));
    expect(entries.some(({ id }) => id === second)).toBe(false);
    expect(entries).toContainEqual(expect.objectContaining({ type: "label", targetId: first, label: "BOOKMARK" }));
    expect(await client.switchSession(original.sessionFile!)).toEqual({ cancelled: false });
    expect((await client.getState()).sessionId).toBe(original.sessionId);
    await client.stop();
    const referencedFork = new RpcClient({ cliPath, cwd: temp, env,
      args: [...args, "--fork", original.sessionFile!, "--session-id", "reference-copy"] });
    clients.push(referencedFork);
    await referencedFork.start();
    expect((await referencedFork.getState()).sessionId).toBe("reference-copy");
    expect((await referencedFork.getEntries()).entries)
      .toContainEqual(expect.objectContaining({ id: first, type: "message" }));
    await referencedFork.stop();

    for (const mode of ["rpc", "json", "text"]) {
      const rejected = spawnSync(process.execPath, [cliPath, ...args, "--mode", mode, "--session", original.sessionId], {
        cwd: project, env, encoding: "utf8", timeout: 15_000, input: '{"id":"probe","type":"get_state"}\n',
      });
      expect(rejected.status, rejected.stderr).toBe(1);
      expect(rejected.stderr).toContain("use --fork or an explicit session reference");
      expect(rejected.stdout).not.toContain("Fork this session into current directory?");
    }
    function answerCrossProject(answer: "y" | "n") {
      const replay = spawnSync("python3", ["-c", `
import errno, json, os, pty, select, subprocess, sys, time
master, slave = pty.openpty()
process = subprocess.Popen(sys.argv[2:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
output, answered, state, next_probe = b"", False, None, 0
deadline = time.monotonic() + 15
while time.monotonic() < deadline:
    ready, _, _ = select.select([master], [], [], 0.05)
    if ready:
        try:
            chunk = os.read(master, 65536)
        except OSError as error:
            if error.errno == errno.EIO: break
            raise
        if not chunk: break
        output += chunk
    if not answered and b"Fork this session into current directory?" in output:
        answered = True
        os.write(master, (sys.argv[1] + "\\n").encode())
    if answered and sys.argv[1] == "y" and time.monotonic() >= next_probe:
        os.write(master, b'{"id":"probe","type":"get_state"}\\n')
        next_probe = time.monotonic() + 0.1
    for line in output.splitlines():
        try: value = json.loads(line)
        except (ValueError, UnicodeDecodeError): continue
        if value.get("type") == "response" and value.get("id") == "probe": state = value.get("data")
    if state or process.poll() is not None: break
if process.poll() is None: process.terminate()
code = process.wait(timeout=5)
os.close(master)
print(json.dumps({"code": code, "asked": answered, "output": output.decode(errors="replace"), "state": state}))
`, answer, process.execPath, cliPath, ...args, "--mode", "rpc", "--session", original.sessionId], {
        cwd: project, env, encoding: "utf8", timeout: 20_000,
      });
      expect(replay.status, replay.stderr).toBe(0);
      const result = JSON.parse(replay.stdout) as { code: number; asked: boolean; output: string; state?: { sessionId: string } };
      expect(result.asked, result.output).toBe(true);
      if (answer === "n") expect(result.code, result.output).toBe(0);
      return result;
    }
    expect(answerCrossProject("n").output).toContain("Aborted.");
    const forked = answerCrossProject("y").state;
    expect(forked?.sessionId).toBeDefined();
    expect(forked?.sessionId).not.toBe(original.sessionId);
    const read = new DatabaseSync(database, { readOnly: true });
    try {
      expect(read.prepare("SELECT cwd, parent_id FROM pi_cli_sessions WHERE id = ?").get(forked!.sessionId))
        .toMatchObject({ cwd: project, parent_id: original.sessionId });
      expect(read.prepare("SELECT cwd FROM pi_cli_sessions WHERE id = ?").get(original.sessionId))
        .toMatchObject({ cwd: temp });
    } finally {
      read.close();
    }
  } finally {
    await Promise.allSettled(clients.map((client) => client.stop()));
    rmSync(temp, { recursive: true, force: true });
  }
});
