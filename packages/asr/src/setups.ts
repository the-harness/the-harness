import { randomUUID } from "node:crypto";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { onScopeDispose } from "reactivity";
import { AsrRpcContract } from "./contract.ts";
import { AsrService, type AsrStreamSession } from "./index.ts";

interface ManagedSession {
  readonly session: AsrStreamSession;
  readonly abortController: AbortController;
}

export const useAsrRpcHandlers = defineSetup(() => {
  const asr = inject(AsrService);
  const rpc = inject(RpcServerService);
  const sessions = new Map<string, ManagedSession>();

  onScopeDispose(() => {
    for (const entry of sessions.values()) {
      entry.abortController.abort();
      void entry.session.cancel();
    }
    sessions.clear();
  });

  rpc.useHandlers(AsrRpcContract, {
    status: async () => {
      const providers = asr.listProviders();
      return {
        available: providers.length > 0,
        defaultProviderId: asr.getDefaultProviderId(),
        providers: [...providers],
      };
    },
    start: async (input) => {
      const { providerId } = AsrRpcContract.endpoints.start.input.parse(input);
      const targetId = providerId ?? asr.getDefaultProviderId();
      const providers = asr.listProviders();
      const info = providers.find((item) => item.id === targetId);
      if (!info) {
        throw new Error(
          targetId ? `ASR provider "${targetId}" is not available` : "No ASR provider configured",
        );
      }
      const abortController = new AbortController();
      const session = asr.createStream({
        providerId: info.id,
        signal: abortController.signal,
      });
      const sessionId = randomUUID();
      sessions.set(sessionId, { session, abortController });
      return {
        sessionId,
        providerId: info.id,
        supportsStreaming: info.supportsStreaming,
      };
    },
    push: async (input) => {
      const { sessionId, pcmBase64 } = AsrRpcContract.endpoints.push.input.parse(input);
      const entry = sessions.get(sessionId);
      if (!entry) return;
      const bytes = Buffer.from(pcmBase64, "base64");
      if (bytes.byteLength > 0) {
        await entry.session.push(bytes);
      }
    },
    finish: async (input) => {
      const { sessionId } = AsrRpcContract.endpoints.finish.input.parse(input);
      const entry = sessions.get(sessionId);
      if (!entry) return { text: "" };
      sessions.delete(sessionId);
      const result = await entry.session.finish();
      return {
        text: result.text,
        durationMs: result.durationMs,
      };
    },
    cancel: async (input) => {
      const { sessionId } = AsrRpcContract.endpoints.cancel.input.parse(input);
      const entry = sessions.get(sessionId);
      if (!entry) return;
      sessions.delete(sessionId);
      entry.abortController.abort();
      await entry.session.cancel();
    },
    events: async (input, ctx) => {
      const { sessionId } = AsrRpcContract.endpoints.events.input.parse(input);
      const entry = sessions.get(sessionId);
      const encoder = new TextEncoder();
      return new ReadableStream<Uint8Array>({
        async start(controller) {
          if (!entry) {
            controller.enqueue(
              encoder.encode(`${JSON.stringify({ type: "error", message: "ASR session not found" })}\n`),
            );
            controller.close();
            return;
          }
          const onAbort = () => {
            try {
              controller.close();
            } catch {
              // ignore already closed
            }
          };
          ctx.signal?.addEventListener("abort", onAbort, { once: true });
          // Flush an initial frame immediately so HTTP binary streaming headers are sent without waiting for the first ASR chunk.
          controller.enqueue(encoder.encode(`${JSON.stringify({ type: "ready" })}\n`));
          try {
            for await (const event of entry.session.events) {
              if (ctx.signal?.aborted) break;
              controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            controller.enqueue(
              encoder.encode(`${JSON.stringify({ type: "error", message })}\n`),
            );
          } finally {
            ctx.signal?.removeEventListener("abort", onAbort);
            try {
              controller.close();
            } catch {
              // ignore already closed
            }
          }
        },
      });
    },
  });
});
