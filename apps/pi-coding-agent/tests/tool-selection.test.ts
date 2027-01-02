import { join } from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import {
  deepSeekFixtureEnv,
  startDeepSeekSseServer,
  type DeepSeekSseServer,
} from "./deepseek-fixture.ts";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

it(
  "sends the Pi default tools in declaration order with matching system instructions",
  { timeout: 60_000 },
  async () => {
    const temp = usePiTestDir("pi-cli-tools-");
    let body: { tools: { name: string }[]; system: unknown } | undefined;
    let server: DeepSeekSseServer | undefined;
    let client: RpcClient | undefined;
    try {
      server = await startDeepSeekSseServer(({ body: requestBody }) => {
        body = requestBody as typeof body;
        return { id: "msg_tools", text: "Done" };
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
        args: ["--no-session", "--no-extensions"],
      });
      await client.start();
      const [, disposition] = await Promise.all([
        client.waitForIdle(15_000),
        client.prompt("Reply briefly."),
      ]);
      expect(disposition).toBe("started");
      if (!body) throw new Error("Expected a provider request");
      const order = ["read", "bash", "edit", "write"];
      expect(body.tools.map(({ name }) => name)).toEqual(order);
      const prompt = JSON.stringify(body.system).match(/<tools>(.*?)<\/tools>/)?.[1] ?? "";
      const listed = [...prompt.matchAll(/- (\w+):/g)].map((match) => match[1]);
      expect(listed).toEqual(order);
    } finally {
      await client?.stop();
      await server?.close();
    }
  },
);
