import { CwdService } from "@harness/cwd";
import {
  createDescriptor,
  CurrentScope,
  inject,
  onServiceInit,
  type Scope,
  type ServiceEntry,
} from "@harness/di";
import { ExecutorSessionContract } from "@harness/executor-manager/contract";
import { StreamServerService } from "@harness/stream";
import { ServerTransport, type CallHandler, type StreamHandler } from "@harness/transport";
import { onScopeDispose } from "reactivity";

// Module children inherit module services and register routes on the same session transport.
class ModuleSessionTransport extends ServerTransport {
  private readonly session: ServerTransport;

  constructor(session: ServerTransport) {
    super();
    this.session = session;
  }

  override useCall(route: string, handler: CallHandler): void {
    this.session.useCall(route, handler);
  }

  override useStream(route: string, handler: StreamHandler): void {
    this.session.useStream(route, handler);
  }

  override childScope(id: string) {
    return this.session.childScope(id);
  }
}

type Mount = (id: string, session: Scope) => Promise<void>;

export class ExecutorSessions {
  readonly active = new Map<string, Scope>();
  readonly mounts = new Set<Mount>();
}

export function useExecutorSession(setup: () => void): void {
  const owner = inject(CurrentScope);
  const sessions = inject(ExecutorSessions);
  const children = new Map<string, Scope>();
  const mount: Mount = async (id, session) => {
    const child = owner.createChild();
    children.set(id, child);
    const closed = Promise.withResolvers<void>();
    child.onDispose(() => {
      children.delete(id);
      closed.resolve();
    });
    session.onDispose(() => child.dispose());
    const cwd = session.getOptional(CwdService);
    const providers: ServiceEntry[] = [
      [ServerTransport, createDescriptor(ModuleSessionTransport, session.get(ServerTransport))],
    ];
    if (cwd) {
      providers.push([CwdService, createDescriptor(CwdService, cwd.cwd)]);
    }
    child.provideAll(providers);
    child.setup(setup);
    await Promise.race([child.ready(), closed.promise]);
  };

  sessions.mounts.add(mount);
  onScopeDispose(() => {
    sessions.mounts.delete(mount);
    for (const child of children.values()) child.dispose();
  });
  const pending = [...sessions.active].map(([id, session]) => mount(id, session));
  if (pending.length) {
    onServiceInit(async () => {
      await Promise.all(pending);
    });
  }
}

export function useExecutorSessionHandlers(): void {
  const root = inject(CurrentScope);
  const sessions = inject(ExecutorSessions);
  const transport = inject(ServerTransport);
  inject(StreamServerService).useHandlers(ExecutorSessionContract, {
    async *open(input, { signal }) {
      if (!signal) throw new Error("Missing executor session signal");
      const id = crypto.randomUUID();
      const session = root.createChild({ id: `executor-session:${id}` });
      const closed = Promise.withResolvers<void>();
      session.onDispose(() => {
        sessions.active.delete(id);
        closed.resolve();
      });
      const close = () => session.dispose();
      signal.addEventListener("abort", close, { once: true });
      try {
        session.provide(ServerTransport, transport.childScope(id));
        session.provide(CwdService, createDescriptor(CwdService, input?.cwd));
        await session.ready();
        signal.throwIfAborted();
        sessions.active.set(id, session);
        const ready = Promise.all([...sessions.mounts].map((mount) => mount(id, session)));
        await Promise.race([ready, closed.promise]);
        signal.throwIfAborted();
        yield id;
        await closed.promise;
      } finally {
        signal.removeEventListener("abort", close);
        close();
      }
    },
  });
}
