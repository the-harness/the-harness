import { TerminalExitReason } from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";
import { nativeTerminalPrefix, type LinkTerminal } from "../terminal-link-types.ts";
import { createTerminalLinkApi } from "./terminal-links.ts";
import { CancellationTokenSource, Disposable, EventEmitter, Uri } from "./types.ts";
import { TERMINAL_LAUNCH_ERROR_NAME } from "../wire-error.ts";

let terminalCounter = 0;
type TerminalOptions = {
  name?: string;
  cwd?: string | Uri;
  env?: Record<string, string | null>;
  strictEnv?: boolean;
  shellPath?: string;
  shellArgs?: string[];
};
export type HostTerminal = {
  name: string;
  processId: Promise<number | undefined>;
  creationOptions: TerminalOptions;
  readonly exitStatus: { code?: number; reason: TerminalExitReason } | undefined;
  readonly state: { readonly isInteractedWith: boolean; shell?: string };
  sendText(text: string, addNewLine?: boolean): void;
  show(): void;
  dispose(): void;
};

type ProfileOptions = TerminalOptions & { pty?: unknown };
type ProfileResult = ProfileOptions | { options: ProfileOptions } | null | undefined;
interface TerminalProfileProvider {
  // The extension supplies launch options when the user selects its contributed profile.
  provideTerminalProfile(
    token: CancellationTokenSource["token"],
  ): ProfileResult | PromiseLike<ProfileResult>;
}

export function createTerminalApi(bridge: ExtHostBridge) {
  const profileProviders = new Map<string, TerminalProfileProvider["provideTerminalProfile"]>();
  const profileKey = (extensionId: string, id: string) =>
    JSON.stringify([extensionId.toLowerCase(), id]);
  const terminals = new Map<string, HostTerminal>();
  const nativeTerminals = new Map<string, { target: LinkTerminal; terminal: HostTerminal }>();
  const registerTerminalLinkProvider = createTerminalLinkApi(bridge, (target) => {
    const existing = target.extensionId && terminals.get(target.extensionId);
    if (existing) return existing;
    const id = nativeTerminalPrefix + target.id;
    const native = nativeTerminals.get(id);
    if (native) {
      native.target = target;
      return native.terminal;
    }
    const entry: { target: LinkTerminal; terminal: HostTerminal } = {
      target,
      terminal: {
        get name() {
          return entry.target.title;
        },
        creationOptions: { cwd: target.cwd },
        processId: Promise.resolve(target.pid),
        get exitStatus() {
          return entry.target.exited
            ? { code: entry.target.exitCode ?? undefined, reason: TerminalExitReason.Process }
            : undefined;
        },
        get state() {
          return { isInteractedWith: entry.target.isInteractedWith ?? false };
        },
        sendText(text: string, addNewLine = true) {
          void bridge.callMain("terminal.sendText", id, addNewLine ? `${text}\n` : text);
        },
        show() {
          void bridge.callMain("terminal.select", id);
        },
        dispose() {
          void bridge.callMain("terminal.kill", id);
        },
      },
    };
    nativeTerminals.set(id, entry);
    return entry.terminal;
  });
  const opened = new EventEmitter<HostTerminal>(),
    closed = new EventEmitter<HostTerminal>(),
    activeChanged = new EventEmitter<HostTerminal | undefined>();
  const stateChanged = new EventEmitter<HostTerminal>();
  const shellIntegrationChanged = new EventEmitter<never>();
  let active: HostTerminal | undefined;
  bridge.commandHandlers.set("__term.active", (id) => {
    active = terminals.get(String(id));
    activeChanged.fire(active);
  });
  const completionProviders = new Map<
    string,
    {
      provider: {
        provideTerminalCompletions(
          terminal: unknown,
          context: unknown,
          token: CancellationTokenSource["token"],
        ): unknown;
      };
      triggers: string[];
    }
  >();
  bridge.commandHandlers.set("__term.provideCompletions", async (raw) => {
    const request = raw as {
      terminal: {
        shellIntegration?: { cwd?: Parameters<typeof Uri.from>[0]; env?: unknown };
        [key: string]: unknown;
      };
      context: unknown;
    };
    const terminal = {
      ...request.terminal,
      shellIntegration: request.terminal.shellIntegration
        ? {
            ...request.terminal.shellIntegration,
            cwd: request.terminal.shellIntegration.cwd
              ? Uri.from(request.terminal.shellIntegration.cwd)
              : undefined,
          }
        : undefined,
    };
    const source = new CancellationTokenSource();
    try {
      return await Promise.all(
        [...completionProviders.values()].map((entry) =>
          entry.provider.provideTerminalCompletions(terminal, request.context, source.token),
        ),
      );
    } finally {
      source.dispose();
    }
  });
  const dataEmitter = new EventEmitter<{ terminal: unknown; data: string }>();
  const startExecEmitter = new EventEmitter<{
    terminal: unknown;
    execution: { commandLine: { value: string } };
  }>();
  const endExecEmitter = new EventEmitter<{ terminal: unknown; exitCode: number | undefined }>();

  bridge.commandHandlers.set("__term.createProfile", async (rawExtensionId, rawId) => {
    const extensionId = String(rawExtensionId);
    const id = String(rawId);
    const signal = bridge.getRequestSignal?.();
    signal?.throwIfAborted();
    await bridge.activateExtension?.(extensionId);
    if (signal?.aborted) return;
    const key = profileKey(extensionId, id);
    const provide = profileProviders.get(key);
    if (!provide) throw new Error(`No terminal profile provider for ${extensionId}: ${id}`);
    const cancellation = new CancellationTokenSource();
    const cancel = () => cancellation.cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const profile = await provide(cancellation.token);
      if (
        !profile ||
        cancellation.token.isCancellationRequested ||
        profileProviders.get(key) !== provide
      )
        return;
      const options = "options" in profile ? profile.options : profile;
      if ("pty" in options) throw new Error("Extension pseudoterminals are not supported");
      const terminal = api.createTerminal(options);
      const processId = await terminal.processId;
      if (processId === undefined) throw new Error(`Could not launch terminal profile: ${id}`);
      return { name: terminal.name, processId };
    } finally {
      signal?.removeEventListener("abort", cancel);
      cancellation.dispose();
    }
  });
  const api = {
    registerTerminalProfileProvider(id: string, provider: TerminalProfileProvider): Disposable {
      const key = profileKey(bridge.getExtensionId?.() ?? "", id);
      if (profileProviders.has(key))
        throw new Error(`Terminal profile provider already registered: ${id}`);
      const provide = provider.provideTerminalProfile.bind(provider);
      profileProviders.set(key, provide);
      return new Disposable(() => {
        if (profileProviders.get(key) === provide) profileProviders.delete(key);
      });
    },
    get terminals() {
      return [...terminals.values()];
    },
    get activeTerminal() {
      return active;
    },
    onDidChangeTerminalState: stateChanged.event,
    onDidChangeTerminalShellIntegration: shellIntegrationChanged.event,
    onDidOpenTerminal: opened.event,
    onDidCloseTerminal: closed.event,
    onDidChangeActiveTerminal: activeChanged.event,
    registerTerminalCompletionProvider(
      provider: {
        provideTerminalCompletions(
          terminal: unknown,
          context: unknown,
          token: CancellationTokenSource["token"],
        ): unknown;
      },
      ...triggerCharacters: string[]
    ) {
      const id = `completion-${++terminalCounter}`;
      completionProviders.set(id, { provider, triggers: triggerCharacters });
      return new Disposable(() => {
        completionProviders.delete(id);
      });
    },
    onDidWriteTerminalData: dataEmitter.event,
    onDidStartTerminalShellExecution: startExecEmitter.event,
    onDidEndTerminalShellExecution: endExecEmitter.event,
    createTerminal(options?: TerminalOptions | string, shellPath?: string, shellArgs?: string[]) {
      const id = `ext-term-${++terminalCounter}`;
      const name = typeof options === "string" ? options : options?.name;
      const opts: TerminalOptions | undefined =
        typeof options === "string" ? { name, shellPath, shellArgs } : options;
      const cwd = typeof opts?.cwd === "string" ? opts.cwd : opts?.cwd?.fsPath;
      const env = opts?.strictEnv
        ? opts.env
        : (bridge.getTerminalEnvironment?.(opts?.env, cwd) ?? opts?.env);
      const created = bridge
        .callMain("terminal.create", id, {
          name,
          cwd,
          env,
          strictEnv: opts?.strictEnv,
          shell: opts?.shellPath,
          args: opts?.shellArgs,
        })
        .catch(handleLaunchFailure);
      const processId = Promise.withResolvers<number | undefined>();
      let exitStatus: HostTerminal["exitStatus"];
      let state = {
        isInteractedWith: false,
        shell: (opts?.shellPath ?? process.env.SHELL)?.split("/").at(-1),
      };
      let disposed = false;
      function sendAfterLaunch(method: string, ...args: unknown[]) {
        void created
          .then(() => {
            if (terminals.has(id)) return bridge.callMain(method, id, ...args);
          })
          .catch(console.error);
      }
      const term: HostTerminal = {
        name: name ?? "Terminal",
        processId: processId.promise,
        creationOptions: opts ?? {},
        get exitStatus() {
          return exitStatus;
        },
        get state() {
          return state;
        },
        sendText(text: string, addNewLine = true) {
          sendAfterLaunch("terminal.sendText", addNewLine ? `${text}\n` : text);
        },
        show() {
          sendAfterLaunch("terminal.select");
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          sendAfterLaunch("terminal.kill");
        },
      };
      terminals.set(id, term);
      bridge.commandHandlers.set(`__term.opened.${id}`, (pid) => {
        processId.resolve(typeof pid === "number" ? pid : undefined);
        active = term;
        opened.fire(term);
        activeChanged.fire(active);
      });
      bridge.commandHandlers.set(`__term.closed.${id}`, (reason, code) => {
        if (!terminals.delete(id)) return;
        exitStatus = Object.freeze({
          code: typeof code === "number" ? code : undefined,
          reason: (reason as TerminalExitReason | undefined) ?? TerminalExitReason.Unknown,
        });
        processId.resolve(undefined);
        finishClose();
      });

      bridge.commandHandlers.set(`__term.state.${id}`, (value) => {
        const next = value as { isInteractedWith: boolean };
        if (next.isInteractedWith !== state.isInteractedWith) {
          state = { ...state, isInteractedWith: next.isInteractedWith };
          stateChanged.fire(term);
        }
      });
      bridge.commandHandlers.set(`__term.data.${id}`, (data: unknown) => {
        dataEmitter.fire({ terminal: term, data: String(data) });
      });
      bridge.commandHandlers.set(`__term.execStart.${id}`, (cmdLine: unknown) => {
        startExecEmitter.fire({
          terminal: term,
          execution: { commandLine: { value: String(cmdLine) } },
        });
      });
      bridge.commandHandlers.set(`__term.execEnd.${id}`, (exitCode: unknown) => {
        endExecEmitter.fire({
          terminal: term,
          exitCode: typeof exitCode === "number" ? exitCode : undefined,
        });
      });

      function handleLaunchFailure(error: unknown) {
        console.error(error);
        if (!terminals.has(id)) return;
        const rejectedLaunch = error instanceof Error && error.name === TERMINAL_LAUNCH_ERROR_NAME;
        if (rejectedLaunch) opened.fire(term);
        if (!terminals.delete(id)) return;
        exitStatus = Object.freeze({
          code: undefined,
          reason: rejectedLaunch ? TerminalExitReason.Process : TerminalExitReason.Unknown,
        });
        processId.resolve(undefined);
        finishClose();
      }

      function finishClose() {
        closed.fire(term);
        if (active === term) {
          active = [...terminals.values()].at(-1);
          activeChanged.fire(active);
        }
        for (const event of ["opened", "closed", "state", "data", "execStart", "execEnd"])
          bridge.commandHandlers.delete(`__term.${event}.${id}`);
      }

      return term;
    },
    registerTerminalQuickFixProvider(
      id: string,
      provider: { provideTerminalQuickFixes(terminalCommand: unknown): unknown },
    ) {
      const cmd = `__term.quickFix.${id}`;
      bridge.commandHandlers.set(cmd, (terminalCommand: unknown) =>
        provider.provideTerminalQuickFixes(terminalCommand),
      );
      void bridge.callMain("terminal.registerQuickFixProvider", id);
      return {
        dispose() {
          bridge.commandHandlers.delete(cmd);
          void bridge.callMain("terminal.unregisterQuickFixProvider", id);
        },
      };
    },
    registerTerminalLinkProvider,
  };
  return api;
}
