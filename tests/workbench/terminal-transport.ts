import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import type { APIRequestContext, Page } from "@playwright/test";
import { openTestGateway } from "../../apps/web/tests/gateway-client.ts";
import type { TerminalEvent } from "../../packages/terminal/src/contract.ts";
import type { CreateTerminalOptions, TerminalInfo } from "../../packages/terminal/src/index.ts";

export async function openWorkbenchTerminals(origin: string, request: APIRequestContext) {
  const { cookies } = await request.storageState();
  const gateway = await openTestGateway(origin, {
    Origin: origin,
    Cookie: cookies.map(({ name, value }) => name + "=" + value).join("; "),
  });
  return {
    create: (options: CreateTerminalOptions) => gateway.call<TerminalInfo>("terminal.create", options),
    list: () => gateway.call<TerminalInfo[]>("terminal.list"),
    write: (id: string, data: string) => gateway.call<boolean>("terminal.write", { id, data }),
    kill: (id: string) => gateway.call<boolean>("terminal.kill", { id }),
    close: gateway.close,
  };
}

export function observeTerminalTransport(
  page: Page,
  observer: {
    event?(id: string, event: TerminalEvent): void;
    input?(id: string, data: string): void;
    socketError?(error: string): void;
  },
): void {
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/api/transport/ws") return;
    const streams = new Map<string, string>();
    socket.on("framesent", ({ payload }) => {
      const frame = parseJsonFrame(payload);
      if (frame.type === "stream:open" && frame.route === "stream:terminal.events")
        streams.set(frame.id, frame.body.id);
      if (frame.type === "stream:close") streams.delete(frame.id);
      if (frame.type === "request" && frame.route === "rpc:terminal.write")
        observer.input?.(frame.body.id, frame.body.data);
    });
    socket.on("framereceived", ({ payload }) => {
      const frame = parseJsonFrame(payload);
      const id = streams.get(frame.id);
      if (id && frame.type === "stream:data") observer.event?.(id, frame.data);
    });
    if (observer.socketError) socket.on("socketerror", observer.socketError);
  });
}

type FixtureTerminal = Omit<TerminalInfo, "createdAt" | "isInteractedWith">;

export async function mockTerminalTransport(
  page: Page,
  options: {
    list: () => FixtureTerminal[] | Promise<FixtureTerminal[]>;
    create?: () => FixtureTerminal | Promise<FixtureTerminal>;
    kill?: (id: string) => void;
    resize?: (id: string, cols: number, rows: number) => void;
    onStream?: (write: (data: string) => void) => void;
    onEvent?: (id: string, emit: (event: TerminalEvent) => void) => void;
    onDisconnect?: (disconnect: (error?: string) => void) => void;
  },
): Promise<void> {
  await page.routeWebSocket("**/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    const terminals = new Map<string, TerminalInfo>();
    const streams = new Set<string>();
    function remember(info: FixtureTerminal): TerminalInfo {
      const terminal = { createdAt: 0, isInteractedWith: false, ...info };
      terminals.set(terminal.id, terminal);
      return terminal;
    }
    function send(frame: Record<string, unknown>): void {
      socket.send(stringifyJsonFrame(frame));
    }
    socket.onMessage(async (raw) => {
      const frame = parseJsonFrame(raw);
      const { id, route, body } = frame;
      if (frame.type === "stream:open" && route === "stream:terminal.events") {
        const info = terminals.get(body.id);
        if (info) {
          streams.add(id);
          send({ type: "stream:data", id, data: { type: "snapshot", info, data: "Terminal ready\r\n" } });
          options.onEvent?.(body.id, (data) => send({ type: "stream:data", id, data }));
          options.onStream?.((data) => send({ type: "stream:data", id, data: { type: "data", data } }));
          options.onDisconnect?.((error) => send(error ? { type: "stream:error", id, error } : { type: "stream:end", id }));
        } else {
          send({ type: "stream:data", id, data: { type: "missing" } });
          send({ type: "stream:end", id });
        }
        return;
      }
      if (frame.type === "stream:close" && streams.delete(id)) return;
      if (frame.type !== "request" || !route?.startsWith("rpc:terminal.")) {
        server.send(raw);
        return;
      }
      try {
        let result: unknown;
        if (route === "rpc:terminal.list") result = (await options.list()).map(remember);
        if (route === "rpc:terminal.create" || route === "rpc:terminal.ensureDefault") {
          if (!options.create) throw new Error("Unexpected terminal creation");
          result = remember(await options.create());
        }
        if (route === "rpc:terminal.kill") {
          options.kill?.(body.id);
          result = terminals.delete(body.id);
        }
        if (route === "rpc:terminal.write") result = terminals.has(body.id);
        if (route === "rpc:terminal.resize") {
          const terminal = terminals.get(body.id);
          if (terminal) {
            terminal.cols = body.cols;
            terminal.rows = body.rows;
          }
          options.resize?.(body.id, body.cols, body.rows);
        }
        send({ type: "response", id, ok: true, result });
      } catch (error) {
        send({ type: "response", id, ok: false, error: String(error) });
      }
    });
    server.onMessage((raw) => socket.send(raw));
  });
}
