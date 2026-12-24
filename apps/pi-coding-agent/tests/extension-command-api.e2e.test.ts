import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";

it("enumerates resource commands and runs replacement callbacks and active extension commands", { timeout: 90_000 }, async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-extension-command-api-"));
  const build = join(temp, "dist");
  const extension = join(temp, "extension.ts");
  const log = join(temp, "events.jsonl");
  let client: RpcClient | undefined;
  try {
    symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
    writeFileSync(join(temp, "template.md"), "---\ndescription: Template command\n---\nTemplate body\n");
    mkdirSync(join(temp, "skill"));
    writeFileSync(join(temp, "skill", "SKILL.md"), "---\nname: fixture-skill\ndescription: Skill command\n---\nSkill body\n");
    writeFileSync(log, "");
    writeFileSync(extension, `
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
const record = event => appendFileSync(process.env.COMMAND_API_LOG, JSON.stringify(event) + "\\n");
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
export default function(pi) {
  let cancelNext = false;
  pi.registerProvider("command-fixture", {
    api: "command-fixture-api", baseUrl: "http://127.0.0.1:1", apiKey: "fixture",
    models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false,
      contextWindow: 20000, maxTokens: 1000, cost }],
    streamSimple(model, context) {
      record({ request: context.messages.filter(message => message.role !== "system") });
      const last = context.messages.at(-1);
      const active = last?.role === "user" && JSON.stringify(last.content).includes("active-command");
      const message = {
        role: "assistant", api: model.api, provider: model.provider, model: model.id,
        stopReason: active ? "toolUse" : "stop", timestamp: Date.now(),
        content: active ? [{ type: "toolCall", id: "send-active", name: "send_active", arguments: {} }]
          : [{ type: "text", text: "Fixture done" }],
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost },
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
  pi.registerTool({ name: "send_active", label: "Send active", description: "Send command while active",
    parameters: { type: "object", properties: {} },
    async execute() {
      pi.sendUserMessage("/mark", { deliverAs: "followUp", expandPromptTemplates: true });
      pi.sendUserMessage("/mark", { expandPromptTemplates: true });
      return { content: [{ type: "text", text: "Sent" }], details: {} };
    },
  });
  const replaced = reason => async fresh => {
    record({ replaced: reason, cwd: fresh.cwd, sessionId: fresh.sessionManager.getSessionId(), model: fresh.model.id });
    await fresh.sendMessage({ customType: "replacement", content: reason, display: false });
  };
  pi.on("session_before_switch", () => {
    if (cancelNext) { cancelNext = false; return { cancel: true }; }
  });
  pi.registerCommand("commands", { handler() { record({ commands: pi.getCommands() }); } });
  pi.registerCommand("mark", { handler(_args, ctx) { record({ commandExecuted: true, idle: ctx.isIdle() }); } });
  pi.registerCommand("new-setup", { async handler(_args, ctx) {
    await ctx.newSession({
      setup: async manager => {
        record({ setup: true });
        manager.appendCustomEntry("setup-marker", { initialized: true });
        manager.appendMessage({ role: "user", content: "Setup user message", timestamp: Date.now() });
      },
      withSession: replaced("new"),
    });
  } });
  pi.registerCommand("fork-with", { async handler(entryId, ctx) {
    await ctx.fork(entryId, { position: "at", withSession: replaced("fork") });
  } });
  pi.registerCommand("switch-with", { async handler(reference, ctx) {
    await ctx.switchSession(reference, { withSession: replaced("switch") });
  } });
  pi.registerCommand("cancel-setup", { async handler(_args, ctx) {
    cancelNext = true;
    record({ cancelled: (await ctx.newSession({
      setup: async () => record({ unexpectedSetup: true }),
      withSession: async () => record({ unexpectedReplacement: true }),
    })).cancelled });
  } });
}
`);
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", build]);
    client = new RpcClient({
      cliPath: join(build, "cli.js"),
      cwd: temp,
      model: "command-fixture/fixture",
      env: { ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: join(temp, "agent"), COMMAND_API_LOG: log },
      args: ["--session-dir", join(temp, "sessions"), "--no-approve", "--no-mcp", "--no-context-files", "--no-skills",
        "--no-themes", "-e", extension, "--prompt-template", join(temp, "template.md"), "--skill", join(temp, "skill")],
    });
    await client.start();
    const events = (): Record<string, any>[] => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

    expect(await client.prompt("/commands")).toBe("handled");
    expect(events().find(event => event.commands)?.commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "commands", source: "extension" }),
      expect.objectContaining({ name: "template", description: "Template command", source: "prompt", sourceInfo: expect.any(Object) }),
      expect.objectContaining({ name: "skill:fixture-skill", description: "Skill command", source: "skill", sourceInfo: expect.any(Object) }),
    ]));

    expect(await client.prompt("/cancel-setup")).toBe("handled");
    expect(events()).toContainEqual({ cancelled: true });
    expect(events().some(event => event.unexpectedSetup || event.unexpectedReplacement)).toBe(false);
    expect(await client.prompt("/new-setup")).toBe("handled");
    const freshId = (await client.getState()).sessionId;
    const initialEntries = (await client.getEntries()).entries;
    expect(initialEntries).toContainEqual(expect.objectContaining({
      type: "custom", customType: "setup-marker", data: { initialized: true },
    }));
    expect(await client.getMessages()).toContainEqual(expect.objectContaining({
      role: "custom", customType: "replacement", content: "new",
    }));
    expect(events().findIndex(event => event.setup)).toBeLessThan(events().findIndex(event => event.replaced === "new"));
    await Promise.all([client.waitForIdle(15_000), client.prompt("after-setup")]);
    expect(events().find(event => event.request)?.request).toContainEqual(expect.objectContaining({
      role: "user", content: expect.arrayContaining([expect.objectContaining({ type: "text", text: "Setup user message" })]),
    }));
    const user = initialEntries.find(entry => entry.type === "message" && entry.message.role === "user");
    expect(user).toBeDefined();
    expect(await client.prompt(`/fork-with ${user!.id}`)).toBe("handled");
    const forkId = (await client.getState()).sessionId;
    expect(forkId).not.toBe(freshId);
    expect(await client.prompt(`/switch-with ${freshId}`)).toBe("handled");
    expect((await client.getState()).sessionId).toBe(freshId);
    expect(await client.prompt(`/switch-with ${freshId}`)).toBe("handled");
    expect(events().filter(event => event.replaced)).toEqual([
      expect.objectContaining({ replaced: "new", cwd: temp, sessionId: freshId, model: "fixture" }),
      expect.objectContaining({ replaced: "fork", cwd: temp, sessionId: forkId, model: "fixture" }),
      expect.objectContaining({ replaced: "switch", cwd: temp, sessionId: freshId, model: "fixture" }),
      expect.objectContaining({ replaced: "switch", cwd: temp, sessionId: freshId, model: "fixture" }),
    ]);

    const requestsBefore = events().filter(event => event.request).length;
    await Promise.all([client.waitForIdle(15_000), client.prompt("active-command")]);
    expect(events()).toContainEqual({ commandExecuted: true, idle: false });
    expect(events().filter(event => event.commandExecuted)).toHaveLength(2);
    const requests = events().filter(event => event.request).slice(requestsBefore);
    expect(requests).toHaveLength(2);
    expect(requests.flatMap(event => event.request).some(message => message.role === "user" && JSON.stringify(message.content).includes("/mark"))).toBe(false);
  } finally {
    await client?.stop();
    rmSync(temp, { recursive: true, force: true });
  }
});
