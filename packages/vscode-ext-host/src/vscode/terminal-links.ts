import type { LinkTerminal, TerminalLinkDescriptor } from "../terminal-link-types.ts";
import type { ExtHostBridge } from "./bridge.ts";
import type { HostTerminal } from "./terminal.ts";
import { CancellationTokenSource, Disposable, type TerminalLink } from "./types.ts";

type ProviderResult<T> = T | undefined | null | PromiseLike<T | undefined | null>;

// Extensions implement detection and activation for their terminal links.
interface TerminalLinkProvider<T extends TerminalLink> {
  provideTerminalLinks(
    context: { line: string; terminal: HostTerminal },
    token: CancellationTokenSource["token"],
  ): ProviderResult<T[]>;
  handleTerminalLink(link: T): ProviderResult<void>;
}

type Registration = {
  provide: TerminalLinkProvider<TerminalLink>["provideTerminalLinks"];
  activate: (link: TerminalLink) => ProviderResult<void>;
};

export function createTerminalLinkApi(
  bridge: ExtHostBridge,
  getTerminal: (target: LinkTerminal) => HostTerminal,
) {
  const providers = new Set<Registration>();
  const links = new Map<number, { registration: Registration; link: TerminalLink }>();
  let nextLinkId = 0;
  let request = 0;

  const clear = () => {
    request++;
    links.clear();
  };
  bridge.commandHandlers.set("__term.provideLinks", async (target, value) => {
    clear();
    const current = request;
    if (!providers.size) return [];
    const terminal = getTerminal(target as LinkTerminal);
    const line = String(value);
    const source = new CancellationTokenSource();
    const signal = bridge.getRequestSignal?.();
    const cancelled = Promise.withResolvers<undefined>();
    const cancel = () => {
      source.cancel();
      cancelled.resolve(undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted) return [];
      const provided = Promise.all(
        [...providers].map(async (registration) => {
          try {
            const found = await registration.provide({ terminal, line }, source.token);
            return { registration, found };
          } catch {
            return { registration, found: undefined };
          }
        }),
      );
      const results = await Promise.race([provided, cancelled.promise]);
      if (!results || signal?.aborted || request !== current) return [];
      const descriptors: TerminalLinkDescriptor[] = [];
      for (const { registration, found } of results) {
        if (!providers.has(registration) || !Array.isArray(found)) continue;
        for (const link of found) {
          if (!link) continue;
          const { startIndex, length, tooltip } = link;
          if (
            !Number.isInteger(startIndex) ||
            !Number.isInteger(length) ||
            startIndex < 0 ||
            length < 1 ||
            startIndex + length > line.length
          ) continue;
          const id = ++nextLinkId;
          links.set(id, { registration, link });
          descriptors.push({ id, startIndex, length, tooltip });
        }
      }
      return descriptors;
    } finally {
      signal?.removeEventListener("abort", cancel);
      source.dispose();
    }
  });
  bridge.commandHandlers.set("__term.handleLink", (id) => {
    const selected = links.get(Number(id));
    if (selected && providers.has(selected.registration))
      return selected.registration.activate(selected.link);
  });
  return <T extends TerminalLink>(provider: TerminalLinkProvider<T>): Disposable => {
    const registration: Registration = {
      provide: provider.provideTerminalLinks.bind(provider),
      activate: (link) => provider.handleTerminalLink(link as T),
    };
    providers.add(registration);
    if (providers.size === 1) void bridge.callMain("terminal.registerLinkProvider");
    return new Disposable(() => {
      providers.delete(registration);
      for (const [id, entry] of links) if (entry.registration === registration) links.delete(id);
      if (providers.size === 0) {
        clear();
        void bridge.callMain("terminal.unregisterLinkProvider");
      }
    });
  };
}
