import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { RpcClient, type JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import {
  deepSeekFixtureEnv,
  startDeepSeekSseServer,
  type DeepSeekSseServer,
} from "./deepseek-fixture.ts";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

it(
  "uses Pi extension Bash operations for user and model commands",
  { timeout: 60_000 },
  async () => {
    const temp = usePiTestDir("pi-cli-bash-");
    const extension = join(temp, "shell.ts");
    const requests: { messages: unknown }[] = [];
    let server: DeepSeekSseServer | undefined;
    let client: RpcClient | undefined;
    try {
      writeFileSync(
        extension,
        `
      import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
      export default function(pi) {
        const operations = {
          async exec(command, cwd, { onData }) {
            onData(Buffer.from("Extension handled " + command));
            return { exitCode: 7 };
          },
        };
        pi.on("user_bash", () => ({ operations }));
        pi.registerTool(createBashToolDefinition(process.cwd(), { operations }));
      }
    `,
      );
      server = await startDeepSeekSseServer(({ body }) => {
        requests.push(body as { messages: unknown });
        return requests.length === 1
          ? {
              id: "msg_bash",
              toolUse: { id: "call_bash", name: "bash", input: { command: "MODEL-COMMAND" } },
            }
          : { id: "msg_bash", text: "Done" };
      });
      client = new RpcClient({
        cliPath: ensureBuiltPiCli(),
        cwd: temp,
        env: {
          ...process.env,
          ...deepSeekFixtureEnv(server.origin),
          PI_CODING_AGENT_DIR: join(temp, "agent"),
        },
        model: "deepseek-flash",
        args: ["--no-session", "-e", extension],
      });
      const emitted: JsonAgentSessionEvent[] = [];
      client.onEvent((event) => emitted.push(event));
      await client.start();
      expect(await client.bash("USER-COMMAND")).toMatchObject({
        output: "Extension handled USER-COMMAND",
        exitCode: 7,
      });
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "bash_execution_update",
          delta: "Extension handled USER-COMMAND",
        }),
      );
      const [, disposition] = await Promise.all([
        client.waitForIdle(15_000),
        client.prompt("Run a Bash command."),
      ]);
      expect(disposition).toBe("started");
      expect(requests).toHaveLength(2);
      const wire = JSON.stringify(requests[1]?.messages);
      expect(wire).toContain("Extension handled MODEL-COMMAND");
      expect(wire).toContain('"is_error":true');
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "tool_execution_end",
          toolName: "bash",
          isError: true,
          result: expect.objectContaining({
            structuredContent: expect.objectContaining({ exit_code: 7 }),
          }),
        }),
      );
    } finally {
      await client?.stop();
      await server?.close();
    }
  },
);
