import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vite-plus/test";
import type { WebSocket } from "ws";
import type { TerminalInfo } from "@harness/terminal";
import type { TerminalEvent } from "@harness/terminal/contract";
import { parseJsonFrame, stringifyJsonFrame } from "../../../tests/helpers/transport-frames.ts";
import { openTestGateway } from "./gateway-client.ts";

const appRoot = new URL("../", import.meta.url);

it("serves PTY sessions and extension Webview resources from the built server", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", appRoot));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "built-workbench-"));
  try {
    const extensions = join(root, "extensions");
    const fixture = join(extensions, "built-routes");
    await mkdir(fixture, { recursive: true });
    await writeFile(
      join(fixture, "package.json"),
      JSON.stringify({
        name: "built-routes",
        publisher: "fixture",
        version: "1.0.0",
        main: "extension.cjs",
        activationEvents: ["onCommand:fixture.openPanel"],
      }),
    );
    await writeFile(join(fixture, "panel.css"), ".panel { color: red }");
    await writeFile(join(fixture, "extension.cjs"), [
      'const vscode = require("vscode");',
      "exports.activate = (context) => {",
      "  let panel;",
      '  context.subscriptions.push(vscode.commands.registerCommand("fixture.openPanel", () => {',
      '    panel = vscode.window.createWebviewPanel("fixture", "Built fixture", 1, {',
      "      localResourceRoots: [context.extensionUri],",
      "    });",
      '    return panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "panel.css")).toString();',
      "  }));",
      '  context.subscriptions.push(vscode.commands.registerCommand("fixture.closePanel", () => panel.dispose()));',
      "};",
    ].join("\n"));

    // The built server resolves native dependencies from its installation directory.
    await symlink(
      fileURLToPath(new URL("node_modules/", appRoot)),
      join(root, "node_modules"),
      "junction",
    );
    const dist = join(root, "dist");
    await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "--eval",
      'import { buildWeb } from "./scripts/build.mjs"; await buildWeb(new URL(process.argv[1]));',
      pathToFileURL(dist + "/").href,
    ], {
      cwd: fileURLToPath(appRoot),
      env: { ...process.env, NODE_ENV: "production" },
      timeout: 60_000,
    });

    const token = randomUUID();
    const signal = AbortSignal.timeout(20_000);
    const child = spawn(process.execPath, [join(dist, "server", "main.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: "0",
        HARNESS_TOKEN: token,
        HARNESS_ORIGIN: "",
        HARNESS_DATA_DIR: ":memory:",
        HARNESS_SECRET_STORAGE_KEY_FILE: "",
        HARNESS_VSCODE_DATA_DIR: join(root, "vscode"),
        HARNESS_VSCODE_EXTENSIONS_DIR: extensions,
        DEEPSEEK_API_KEY: "",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const closed = once(child, "close");
    try {
      const lines = createInterface({ input: child.stdout });
      let origin: string | undefined;
      for await (const [line] of on(lines, "line", { close: ["close"], signal })) {
        const address = /^Harness listening on (https?:\/\/[^?\s]+)/.exec(String(line))?.[1];
        if (address) {
          origin = new URL(address).origin;
          break;
        }
      }
      if (!origin) throw new Error("The built server exited before listening");

      await checkDocumentAuthGate(origin, token, signal);

      const gateway = await openTestGateway(origin, { Authorization: "Bearer " + token });
      try {
        const image = await gateway.call<{ width: number; height: number }>("images.upload", {
          data: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWP4z8DwH4QZYAwAR8oH+Xm0fdIAAAAASUVORK5CYII=",
            "base64",
          ),
          mimeType: "image/png",
        });
        expect(image).toMatchObject({ width: 2, height: 2 });
        await checkTerminal(gateway, root, signal);
        await checkWebview(origin, gateway.socket, root, signal);
      } finally {
        gateway.close();
      }
    } finally {
      child.kill();
      await closed;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

async function checkDocumentAuthGate(origin: string, token: string, signal: AbortSignal): Promise<void> {
  for (const [path, headers] of [
    ["/", undefined],
    ["/index.html", undefined],
    ["/sessions/123", { "Sec-Fetch-Dest": "document" }],
  ] as const) {
    const response = await fetch(`${origin}${path}`, { headers, signal });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Sign in to Harness");
    expect(html).not.toContain("/assets/");
  }

  const unauthAsset = await fetch(`${origin}/sessions/123`, { signal });
  expect(unauthAsset.status).toBe(401);

  const navigation = get(`${origin}/?token=${encodeURIComponent(token)}`, {
    headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
    signal,
  });
  const [login] = await once(navigation, "response");
  login.resume();
  expect(login.statusCode).toBe(303);
  const cookie = login.headers["set-cookie"]?.[0]?.split(";")[0];
  expect(cookie).toBeTruthy();

  const app = await fetch(`${origin}/`, {
    headers: { Cookie: cookie!, Origin: origin },
    signal,
  });
  expect(app.status).toBe(200);
  const appHtml = await app.text();
  expect(appHtml).not.toContain("Sign in to Harness");
  expect(appHtml).toContain("/assets/");
}

async function checkTerminal(
  gateway: Awaited<ReturnType<typeof openTestGateway>>,
  cwd: string,
  signal: AbortSignal,
): Promise<void> {
  expect(await gateway.call("terminal.list")).toEqual([]);
  const { id } = await gateway.call<TerminalInfo>("terminal.create", {
    cwd,
    shell: process.execPath,
    args: ["-e", "process.stdin.on('data', (data) => process.stdout.write('received:' + data));"],
  });
  const events = on(gateway.socket, "message", { signal, close: ["close"] });
  try {
    gateway.socket.send(stringifyJsonFrame({
      type: "stream:open",
      path: "stream:terminal.events",
      id: "pty",
      body: { id },
    }));
    let snapshot = false;
    let resized = false;
    let output = "";
    for await (const [raw] of events) {
      const frame = parseJsonFrame(raw) as { type: string; id: string; data: TerminalEvent };
      if (frame.id !== "pty" || frame.type !== "stream:data") continue;
      const event = frame.data;
      if (!snapshot) {
        expect(event).toMatchObject({ type: "snapshot", info: { id } });
        snapshot = true;
        await gateway.call("terminal.resize", { id, cols: 90, rows: 25 });
        expect(await gateway.call("terminal.write", { id, data: "workbench\n" })).toBe(true);
      } else if (event.type === "resize") {
        expect(event).toMatchObject({ cols: 90, rows: 25 });
        resized = true;
      } else if (event.type === "data") {
        output += event.data;
      }
      if ((resized && output.includes("received:workbench")) || event.type === "exit") break;
    }
    expect(resized).toBe(true);
    expect(output).toContain("received:workbench");
  } finally {
    gateway.socket.send(JSON.stringify({ type: "stream:close", id: "pty" }));
    expect(await gateway.call("terminal.kill", { id })).toBe(true);
  }
  expect(await gateway.call("terminal.list")).toEqual([]);
}

async function checkWebview(
  origin: string,
  socket: WebSocket,
  root: string,
  signal: AbortSignal,
): Promise<void> {
  const sessionId = randomUUID().replaceAll("-", "");
  const frames = on(socket, "message", { signal, close: ["close"] });
  const send = (frame: Record<string, unknown>) => socket.send(stringifyJsonFrame(frame));
  async function receive(id: string) {
    for (;;) {
      const next = await frames.next();
      if (next.done) throw new Error("The gateway closed while waiting for " + id);
      const frame = parseJsonFrame(next.value[0]) as {
        id: string;
        authority?: { principal: { $variants: string[] } };
        ok?: boolean;
        result?: unknown;
        error?: string;
        data?: { ready?: boolean; requestId?: string };
      };
      const requestId = frame.data?.requestId;
      if (requestId) {
        send({
          type: "request",
          id: "reply-" + requestId,
          path: "rpc:extHost.resolveMainCall",
          body: { sessionId, requestId, result: true },
        });
      }
      if (frame.id === id) return frame;
    }
  }
  async function call(path: string, body: object) {
    const id = randomUUID();
    send({ id, type: "request", path: "rpc:extHost." + path, body });
    const frame = await receive(id);
    if (!frame.ok) throw new Error(frame.error ?? path);
    return frame.result;
  }
  try {
    send({ type: "hello", id: "hello" });
    expect((await receive("hello")).authority?.principal.$variants.at(-1)).toBe(
      "core:access:principal:owner",
    );
    send({
      type: "stream:open",
      id: "events",
      path: "stream:extHost.events",
      body: { sessionId },
    });
    expect((await receive("events")).data).toEqual({ ready: true });
    await call("startSession", {
      sessionId,
      workspaceRoots: [root],
      initialState: { webviewResourceBase: origin + "/api/vscode-webview-resource/" + sessionId + "/" },
    });
    const resource = (await call("executeCommand", {
      sessionId,
      command: "fixture.openPanel",
    })) as string;
    const response = await fetch(resource, { headers: { Origin: "null" }, signal });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/css");
    expect(await response.text()).toBe(".panel { color: red }");
    await call("executeCommand", { sessionId, command: "fixture.closePanel" });
    expect((await fetch(resource, { signal })).status).toBe(404);
    await call("stopSession", { sessionId });
  } finally {
    await frames.return?.();
  }
}
