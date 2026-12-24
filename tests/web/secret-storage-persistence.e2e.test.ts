import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vite-plus/test";
import { createMainThreadAuthentication } from "../../packages/vscode-ext-host/src/main-thread/authentication.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

const githubAuthFixtureSource = String.raw`
const vscode = require("vscode");
exports.activate = (context) => {
  const SECRET_KEY = "github.auth";
  const changes = new vscode.EventEmitter();
  const readSessions = async () => {
    const raw = await context.secrets.get(SECRET_KEY);
    return raw ? JSON.parse(raw) : [];
  };
  context.subscriptions.push(
    changes,
    context.secrets.onDidChange((event) => {
      if (event.key === SECRET_KEY) changes.fire({});
    }),
    vscode.authentication.registerAuthenticationProvider("github", "GitHub", {
      onDidChangeSessions: changes.event,
      async getSessions(scopes) {
        const sessions = await readSessions();
        if (!scopes || scopes.length === 0) return sessions;
        return sessions.filter((s) => scopes.every((scope) => s.scopes.includes(scope)));
      },
      async createSession(scopes) {
        const session = {
          id: "gh-session-1",
          accessToken: "gho_persisted_token",
          account: { id: "octocat", label: "octocat" },
          scopes: [...scopes],
        };
        const sessions = await readSessions();
        sessions.push(session);
        await context.secrets.store(SECRET_KEY, JSON.stringify(sessions));
        changes.fire({ added: [session] });
        return session;
      },
      async removeSession(id) {
        const sessions = (await readSessions()).filter((s) => s.id !== id);
        await context.secrets.store(SECRET_KEY, JSON.stringify(sessions));
      },
    }),
    vscode.commands.registerCommand("test.getGithubSession", (options) =>
      vscode.authentication.getSession("github", ["read:user"], options),
    ),
  );
};
`;

it("persists GitHub authentication secrets globally across workspaces and server restarts without HARNESS_SECRET_STORAGE_KEY_FILE", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "secret-persistence-"));
  const dataDir = join(root, "data");
  const extDir = join(root, "extensions", "github-auth-fixture");
  mkdirSync(extDir, { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({
      publisher: "vscode",
      name: "github-authentication",
      version: "1.0.0",
      main: "./extension.cjs",
      activationEvents: ["onAuthenticationRequest:github", "onCommand:test.getGithubSession"],
    }),
  );
  writeFileSync(join(extDir, "extension.cjs"), githubAuthFixtureSource);

  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", dataDir);
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);

  const attachAuthRouter = (
    host: InstanceType<
      typeof import("../../packages/vscode-ext-host/src/service.ts").ExtensionHostService
    >,
  ) => {
    const authBySession = new Map<string, ReturnType<typeof createMainThreadAuthentication>>();
    const getAuth = (sessionId: string) => {
      let auth = authBySession.get(sessionId);
      if (!auth) {
        auth = createMainThreadAuthentication(
          { showQuickPick: async (items) => items[0] },
          {
            executeCommand: (targetSessionId, command, args) =>
              host.executeCommand(targetSessionId, command, ...args),
          },
        );
        authBySession.set(sessionId, auth);
      }
      return auth;
    };
    return host.onMainThreadCall(async (sessionId, method, args, requestId) => {
      try {
        let result: unknown;
        if (method.startsWith("auth.")) {
          result = await getAuth(sessionId)(method, args, sessionId);
        } else if (method === "memento.load") {
          result = {};
        }
        if (requestId) host.resolveMainCall(requestId, result);
      } catch (error) {
        if (requestId) {
          host.resolveMainCall(
            requestId,
            undefined,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    });
  };

  try {
    const [web, sqlite, extHost] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/vscode-ext-host/src/index.ts")>(
        "/packages/vscode-ext-host/src/index.ts",
      ),
    ]);

    const firstScope = web.createServerScope();
    const firstDb = firstScope.get(sqlite.SqliteService);
    const firstHost = firstScope.get(extHost.ExtensionHostService);
    const offFirst = attachAuthRouter(firstHost);
    try {
      await firstScope.ready();
      expect(existsSync(join(dataDir, "secret-storage.key"))).toBe(true);

      await firstHost.scanExtensions(join(root, "extensions"));
      await firstHost.startSession("workspace-a", [join(root, "ws-a")]);
      await firstHost.startSession("workspace-b", [join(root, "ws-b")]);

      const created = await firstHost.executeCommand<{
        accessToken: string;
        account: { id: string; label: string };
      }>("workspace-a", "test.getGithubSession", { createIfNone: true });
      expect(created?.accessToken).toBe("gho_persisted_token");
      expect(created?.account.label).toBe("octocat");

      // A different workspace session immediately sees the same global GitHub session.
      const fromOtherWorkspace = await firstHost.executeCommand<{
        accessToken: string;
        account: { id: string; label: string };
      }>("workspace-b", "test.getGithubSession", { silent: true });
      expect(fromOtherWorkspace?.accessToken).toBe("gho_persisted_token");
      expect(fromOtherWorkspace?.account.label).toBe("octocat");

      await firstDb.flush();
    } finally {
      offFirst();
      await firstHost.stopSession("workspace-a");
      await firstHost.stopSession("workspace-b");
      firstScope.dispose();
      await firstDb.close();
    }

    // Reopen the server scope with the same dataDir to simulate a server restart.
    const secondScope = web.createServerScope();
    const secondDb = secondScope.get(sqlite.SqliteService);
    const secondHost = secondScope.get(extHost.ExtensionHostService);
    const offSecond = attachAuthRouter(secondHost);
    try {
      await secondScope.ready();
      await secondHost.scanExtensions(join(root, "extensions"));
      await secondHost.startSession("workspace-c", [join(root, "ws-c")]);

      const afterRestart = await secondHost.executeCommand<{
        accessToken: string;
        account: { id: string; label: string };
      }>("workspace-c", "test.getGithubSession", { silent: true });
      expect(afterRestart?.accessToken).toBe("gho_persisted_token");
      expect(afterRestart?.account.label).toBe("octocat");
    } finally {
      offSecond();
      await secondHost.stopSession("workspace-c");
      secondScope.dispose();
      await secondDb.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
