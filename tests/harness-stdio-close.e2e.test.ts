import { once } from "node:events";
import http2 from "node:http2";
import { PassThrough } from "node:stream";
import { effectScope } from "reactivity";
import { expect, it } from "vite-plus/test";
import { serveStdioRuntime } from "../packages/harness-stdio/src/index.ts";
import { RootServerTransport } from "../packages/transport/src/index.ts";
import { createStdioDuplex } from "../packages/transport-stdio/src/duplex.ts";

it("does not dispatch stdio frames still buffered when the runtime closes", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const requests: string[] = [];
  const streams: string[] = [];
  const transport = new RootServerTransport();
  const scope = effectScope(true);
  scope.run(() => {
    for (const route of ["accepted", "buffered"]) {
      transport.useCall(route, async () => {
        requests.push(route);
        if (route === "accepted") stop();
        return route;
      });
    }
    transport.useStream("/buffered", async function* () {
      streams.push("/buffered");
      yield "/buffered";
    });
  });
  const stop = serveStdioRuntime(transport, { input, output });
  const client = http2.connect("http://localhost", {
    createConnection: () => createStdioDuplex(output, input),
  });
  client.on("error", () => {});

  try {
    await once(client, "remoteSettings");
    const send = (endpoint: string, route: string) => {
      const request = client.request({
        ":method": "POST",
        ":path": endpoint,
        "x-harness-meta": encodeURIComponent(JSON.stringify({ route })),
      });
      request.on("error", () => {});
      request.resume();
      request.end();
    };
    const closed = new Promise<void>((resolve) => client.once("close", resolve));
    send("/call", "accepted");
    send("/call", "buffered");
    send("/stream", "/buffered");
    await closed;
    expect(requests).toEqual(["accepted"]);
    expect(streams).toEqual([]);
  } finally {
    stop();
    scope.stop();
    client.destroy();
    input.destroy();
    output.destroy();
  }
});
