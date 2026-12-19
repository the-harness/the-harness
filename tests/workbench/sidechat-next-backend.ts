import type { Page } from "@playwright/test";

interface Session {
  id: string;
  workspaceId: string;
  title?: string;
  parentId?: string;
  createdAt: number;
  updatedAt: number;
  modelId: string;
  presetId: string;
  meta?: Record<string, unknown>;
}

export async function installSidechatBackend(page: Page, options: {
  forkError?: string;
  holdFork?: boolean;
} = {}) {
  let releasePending: (() => void) | undefined;
  const control = { release: () => releasePending?.(), pending: () => Boolean(releasePending) };
  const sessions: Session[] = [{ id: "audit-root", workspaceId: "audit-workspace", title: "Source for side discussion", createdAt: 1, updatedAt: 1, modelId: "audit-model", presetId: "codex" }];
  const history = [
    { $variants: ["core:llm:user"], id: "audit-prompt", content: [{ $variants: ["core:llm:text"], text: "Source for side discussion" }], meta: {} },
    { $variants: ["core:llm:assistant"], id: "audit-answer", provider: "fixture", model: "audit-model", content: [{ $variants: ["core:llm:text"], text: "A complete answer to carry back." }], meta: {} },
  ];
  await page.routeWebSocket("**/api/transport/ws", (client) => {
    const streams = new Map<string, { route: string; scope: string[] }>();
    let revision = 0;
    const snapshot = (id: string, value: unknown) => client.send(JSON.stringify({ type: "stream:data", id, data: JSON.stringify({ type: "snapshot", snapshot: value }) }));
    const syncSessions = () => {
      for (const [id, stream] of streams) if (stream.route === "stream:state-sync:sessions.items") snapshot(id, { rev: ++revision, items: sessions });
    };
    client.onMessage((raw) => {
      const frame = JSON.parse(String(raw));
      const { type, id, route, scope = [] } = frame;
      if (type === "hello") return client.send(JSON.stringify({ type: "ready", id }));
      if (type === "ping") return client.send(JSON.stringify({ type: "pong", id }));
      if (type === "stream:close") return void streams.delete(id);
      if (type === "stream:open") {
        streams.set(id, { route, scope });
        if (route === "stream:extHost.events") return client.send(JSON.stringify({ type: "stream:data", id, data: JSON.stringify({ ready: true }) }));
        // The transcript stream stays open without updates: this backend never commits a tail.
        if (route === "stream:chatTranscript.subscribe") return;
        if (route === "stream:state-sync:sessions.items") return snapshot(id, { rev: revision, items: sessions });
        if (route === "stream:state-sync:workspaces.items") return snapshot(id, {
          rev: 0,
          items: [{
            id: "audit-workspace",
            name: "Side chat workspace",
            executors: [{
              folders: [{
                $variants: ["core:fs:path", "core:fs:os"],
                harnessId: "local",
                path: process.cwd(),
              }],
            }],
          }],
        });
        if (route === "stream:state-sync:gateway.catalog") return snapshot(id, { value: { defaultHarnessId: "local", items: [{ harnessId: "local", name: "Local", kind: "local", status: "connected" }] } });
        if (route === "stream:state-sync:chatControl.active") return snapshot(id, { value: false });
        if (route === "stream:state-sync:chatControl.notice") return snapshot(id, { value: "" });
        if (route === "stream:state-sync:toolCall.releasableCallIds") return snapshot(id, { value: [] });
        if (route === "stream:state-sync:modelSelection.models") return snapshot(id, { value: [
          { id: "audit-model", name: "Side chat next audit", provider: "fixture", contextWindow: 32000, maxTokens: 1024 },
          { id: "audit-other-model", name: "Alternate side model", provider: "fixture", contextWindow: 32000, maxTokens: 1024 },
        ] });
        if (route === "stream:state-sync:agentPreset.presets") return snapshot(id, { value: [{ id: "codex", name: "Codex", defaultModelId: "audit-model" }] });
        if (route?.endsWith(".revision") || route === "stream:state-sync:extHost.contributionsVersion") return snapshot(id, { value: "audit" });
        if (["stream:state-sync:session-status.active", "stream:state-sync:session-pin.pinned", "stream:state-sync:interaction.active"].includes(route)) return snapshot(id, { entries: {} });
        return snapshot(id, { rev: 0, items: [] });
      }
      if (type !== "request") return;
      if (route === "rpc:sessionFork.fork" && options.forkError) {
        client.send(JSON.stringify({ type: "response", id, ok: false, error: options.forkError }));
        return;
      }
      const input = typeof frame.body === "string" ? JSON.parse(frame.body) : frame.body;
      let result: unknown;
      switch (route) {
        case "rpc:harnessIdentity.get": result = { harnessId: "local" }; break;
        case "rpc:workspaceBrowse.readDir": result = { ok: true, value: { entries: [], truncated: false } }; break;
        case "rpc:workspaceBrowse.setSessionRoots": break;
        case "rpc:chatTranscript.loadMessages": result = { startIndex: 0, entries: history.map((message, index) => ({ index, message })), nextBefore: null, hasMore: false }; break;
        case "rpc:composerDraft.get": result = []; break;
        case "rpc:extHost.getContributions": result = []; break;
        case "rpc:sessions.create": {
          sessions.push({ ...sessions[0]!, id: input.id, title: undefined, workspaceId: input.workspaceId });
          syncSessions();
          break;
        }
        case "rpc:sessions.rename": {
          const session = sessions.find((item) => item.id === input.id);
          if (session) session.title = input.title;
          syncSessions();
          break;
        }
        case "rpc:sessions.remove": {
          const removed = new Set([input.id]);
          for (const session of sessions) if (session.parentId && removed.has(session.parentId)) removed.add(session.id);
          for (let index = sessions.length - 1; index >= 0; index--) if (removed.has(sessions[index]!.id)) sessions.splice(index, 1);
          syncSessions();
          break;
        }
        case "rpc:sidechat.create":
        case "rpc:sessionFork.fork": {
          const source = sessions.find((session) => session.id === scope.at(-1))!;
          const sidechat = route === "rpc:sidechat.create";
          const created: Session = { ...source, id: crypto.randomUUID(), parentId: source.id, title: sidechat ? undefined : `${source.title} (Fork)`, meta: sidechat ? { "core:session-catalog:origin": { $variants: ["core:sidechat:origin"], forkCursor: {} } } : undefined };
          const complete = () => {
            sessions.push(created);
            syncSessions();
            client.send(JSON.stringify({ type: "response", id, ok: true, result: JSON.stringify(created.id) }));
          };
          if (!sidechat && options.holdFork) releasePending = complete;
          else complete();
          return;
        }
        case "rpc:modelSelection.configure": {
          const session = sessions.find((session) => session.id === scope.at(-1));
          if (session && input?.modelId) session.modelId = input.modelId;
          syncSessions();
          break;
        }
        case "rpc:agentPreset.select": {
          const session = sessions.find((session) => session.id === scope.at(-1));
          if (session && input?.presetId) session.presetId = input.presetId;
          syncSessions();
          break;
        }
        case "rpc:workspace.list": result = []; break;
        default:
          if (/list|search|commands|skills/.test(route)) result = [];
      }
      client.send(JSON.stringify({ type: "response", id, ok: true, result: result === undefined ? undefined : JSON.stringify(result) }));
    });
  });
  return control;
}
