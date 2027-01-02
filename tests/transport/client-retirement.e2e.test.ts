import { expect, it } from "vite-plus/test";
import * as di from "../../packages/di/src/index.ts";
import * as zod from "../../packages/rpc/node_modules/zod/index.js";
import * as rpc from "../../packages/rpc/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
type ZodModule = { z: typeof import("zod").z };

it.each(["rpc", "stream"] as const)(
  "reacquires a live %s client from the last consumer's abort callback",
  async (kind) => {
    const root = di.Scope.createRoot();
    const started = Promise.withResolvers<void>();
    const rebound = Promise.withResolvers<(value: string) => Promise<string>>();

    class TestTransport extends transport.TransportClient {
      override async call(
        _route: string,
        { body, signal }: transport.TransportCallOptions = {},
      ) {
        if (!signal) throw new Error("Expected a scoped abort signal");
        signal.throwIfAborted();
        if (body !== JSON.stringify("pending")) return body;
        return await new Promise<never>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              try {
                rebound.resolve(replacementScope.run(acquire));
              } catch (error) {
                rebound.reject(error);
              }
              reject(signal.reason);
            },
            { once: true },
          );
          started.resolve();
        });
      }

      override async *stream(route: string, options?: transport.TransportCallOptions) {
        const result = await this.call(route, options);
        if (typeof result === "string" || result instanceof Uint8Array) yield result;
      }
    }

    const firstScope = root.createChild();
    const lastScope = root.createChild();
    const replacementScope = root.createChild();
    const serviceId = kind === "rpc" ? rpc.RpcClientService : stream.StreamClientService;
    root.provideAll([[transport.TransportClient, TestTransport], serviceId]);

    const acquire = (() => {
      const schema = zod.z.string();
      if (kind === "rpc") {
        const service = root.get(rpc.RpcClientService);
        const contract = rpc.defineRpcContract("client-retirement", {
          echo: rpc.rpc.call(schema, schema),
        });
        return () => service.use(contract).echo;
      }
      const service = root.get(stream.StreamClientService);
      const contract = stream.defineStreamContract("client-retirement", {
        echo: stream.stream.channel(schema, schema),
      });
      return () => {
        const client = service.use(contract);
        return async (value: string) => {
          for await (const chunk of client.echo(value)) return chunk;
          throw new Error("Expected one stream chunk");
        };
      };
    })();

    try {
      const first = firstScope.run(acquire);
      const last = lastScope.run(acquire);
      const pending = first("pending");
      const cancellation = expect(pending).rejects.toMatchObject({ name: "AbortError" });
      await started.promise;
      firstScope.dispose();
      await expect(last("still shared")).resolves.toBe("still shared");

      lastScope.dispose();
      await cancellation;
      const replacement = await rebound.promise;
      await expect(replacement("reused")).resolves.toBe("reused");

      if (kind === "rpc") root.unprovide(rpc.RpcClientService);
      else root.unprovide(stream.StreamClientService);
      expect(() => replacementScope.run(acquire)).toThrow("is disposed");
    } finally {
      root.dispose();
    }
  },
);
