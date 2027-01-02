import { useAccessGuard } from "@harness/access";
import { Context } from "@harness/context";
import {
  defineSetup,
  inject,
  onServiceInit,
  optionalInject,
  useServices,
  useSetup,
} from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { ImageStorageService } from "@harness/image-storage";
import { ImageRpcContract } from "@harness/image-storage/contract";
import { type Message, UserMessage } from "@harness/llm";
import { messagePrincipalField } from "@harness/llm/access";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { sessionParentIdField } from "@harness/session-digest/types";
import { SessionManager } from "@harness/session-manager";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { SessionPromptCapability, SessionReadCapability } from "@harness/session-manager/access";
import { SqliteService } from "@harness/sqlite";
import { watch } from "reactivity";
import { SessionImageService } from "./index.ts";
import { sessionImagesTable } from "./schema.ts";

const isRestricted = (m: Message): boolean =>
  m instanceof UserMessage && m.meta.get(messagePrincipalField) !== undefined;

export const useSessionImageHandlers = defineSetup(() => {
  const images = inject(ImageStorageService);
  const { endpoints } = ImageRpcContract;
  const runtimes = inject(SessionRuntimeManager);
  runtimes.hooks.setup.use(({ scope }, next) => {
    useSetup(() => {
      const sessionImages = inject(SessionImageService);
      useAccessGuard(endpoints.read.route, (a) => a.can(SessionReadCapability.create()));
      useAccessGuard(endpoints.upload.route, (a) => a.can(SessionPromptCapability.create()));
      inject(RpcServerService).useHandlers(ImageRpcContract, {
        upload: async ({ data, mimeType, filename }) => {
          const meta = await images.save(Buffer.from(data), mimeType, filename);
          sessionImages.add(meta.id);
          return meta;
        },
        read: async ({ id }) => {
          if (!sessionImages.has(id)) await scope.ready();
          if (!sessionImages.has(id)) return null;
          const result = await images.read(id);
          return result ? { data: new Uint8Array(result.data), mimeType: result.mimeType } : null;
        },
      });
    });
    next();
  });
});

export const useSessionImageSetupHook = defineSetup(() => {
  const sqlite = inject(SqliteService);
  const sessions = inject(SessionManager);
  const digests = optionalInject(SessionDigestStore);
  onServiceInit(() => sqlite.ensureTable(sessionImagesTable));
  sessions.hooks.remove.use((id, next) => {
    sqlite.write("DELETE FROM session_images WHERE session_id = ?", id);
    next();
  });

  const runtimes = inject(SessionRuntimeManager);
  runtimes.hooks.setup.use(({ id, scope }, next) => {
    useServices([SessionImageService]);
    next();
    useSetup(() => {
      const sessionImages = inject(SessionImageService);
      optionalInject(ModelInput)?.hooks.build.use(async (history, nextPrepare) => {
        await scope.ready();
        const redact = (m: Message) => sessionImages.redactMessage(m);
        return (await nextPrepare(history.map(redact))).map(redact);
      });
      const context = optionalInject(Context);
      if (!context) return;
      onServiceInit(async () => {
        const pId = (await digests?.load(id))?.get(sessionParentIdField);
        const pScope = pId ? runtimes.scopeOf(pId) : undefined;
        if (pScope && !pScope.isDisposed) await pScope.ready();
        if (scope.isDisposed) return;
        const parent = !pScope?.isDisposed ? pScope?.getOptional(SessionImageService) : undefined;
        const record = (m: Message) => {
          if (!isRestricted(m)) sessionImages.recordMessage(m);
          else if (parent) sessionImages.recordMessage(m, parent);
        };
        for (const m of context.pending) record(m);
        for await (const { message } of context.readBackward()) record(message);
      });
      watch(
        () => [context.head, ...context.pending],
        (msgs) => msgs.forEach((m) => m && !isRestricted(m) && sessionImages.recordMessage(m)),
        { flush: "sync" },
      );
    });
  });
});
