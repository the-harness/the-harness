import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type SshPromptKind = "password" | "host-key";

export interface AskPassHandle {
  readonly env: Readonly<Record<string, string>>;
  dispose(): Promise<void>;
}

export function classifySshPrompt(prompt: string): SshPromptKind {
  const lower = prompt.toLowerCase();
  if (
    lower.includes("(yes/no") ||
    lower.includes("authenticity of host") ||
    lower.includes("fingerprint")
  ) {
    return "host-key";
  }
  return "password";
}

function readJsonBody(req: IncomingMessage): Promise<{ prompt?: string }> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(body ? (JSON.parse(body) as { prompt?: string }) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export async function createAskPassServer(
  onPrompt: (prompt: string) => Promise<string | undefined>,
): Promise<AskPassHandle> {
  const token = randomBytes(24).toString("hex");
  const dir = await mkdtemp(join(tmpdir(), "harness-askpass-"));
  const helperPath = join(dir, "askpass.mjs");
  const scriptPath = join(dir, "askpass.sh");

  await writeFile(
    helperPath,
    [
      'const prompt = process.argv[2] ?? "";',
      "const url = process.env.HARNESS_INTERNAL_ASKPASS_URL;",
      "const token = process.env.HARNESS_INTERNAL_ASKPASS_TOKEN;",
      'const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ prompt }) });',
      "if (!res.ok || res.status === 204) process.exit(1);",
      "const data = await res.json();",
      'if (typeof data.value !== "string") process.exit(1);',
      'process.stdout.write(data.value + "\\n");',
    ].join("\n"),
    "utf8",
  );

  await writeFile(
    scriptPath,
    `#!/bin/sh\nexec "${process.execPath}" "${helperPath}" "$1"\n`,
    "utf8",
  );
  await chmod(scriptPath, 0o700);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST" || req.url !== "/prompt") {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    try {
      const { prompt = "" } = await readJsonBody(req);
      const value = await onPrompt(prompt);
      if (value === undefined) {
        res.writeHead(204).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ value }));
    } catch {
      res.writeHead(500).end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    env: {
      SSH_ASKPASS: scriptPath,
      SSH_ASKPASS_REQUIRE: "force",
      DISPLAY: "1",
      HARNESS_INTERNAL_ASKPASS_URL: `http://127.0.0.1:${port}/prompt`,
      HARNESS_INTERNAL_ASKPASS_TOKEN: token,
    },
    async dispose() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
