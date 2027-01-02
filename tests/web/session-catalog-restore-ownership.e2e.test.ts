import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as fs from "../../packages/fs/src/index.ts";
import * as identity from "../../packages/harness-identity/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as variants from "../../packages/variants/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("publishes session summaries from SessionManager and SessionDigestStore", async () => {
  stubServerEnv();
  const root = web.createServerScope({ mockLlm: true });
  await root.ready();
  const db = root.get(sqlite.SqliteService);
  try {
    const server = serverCalls(root.get(transport.ServerTransport), ownerMeta());
    const folder = variants.serializeValue(
      fs.OsFsPath.create({
        harnessId: root.get(identity.HarnessIdentityService).id,
        path: "/tmp/work",
      }),
    );
    await server.handleCall("session-digest.init", [], { id: "created", workspaceId: "default" });
    await server.handleCall("sessions.create", [], { id: "created", draft: true });
    await server.handleCall("session-title.rename", [], { id: "created", title: "Original" });
    await server.handleCall("workspaceBrowse.setSessionRoots", [], {
      sessionId: "created",
      roots: [folder],
    });

    async function snapshot(route: string) {
      const reader = server.handleStream(`state-sync:${route}`, []);
      try {
        return (await reader.next()).value;
      } finally {
        await reader.return(undefined);
      }
    }
    expect(await snapshot("sessions.items")).toMatchObject({
      type: "snapshot",
      snapshot: { items: [{ id: "created" }] },
    });
    expect(await snapshot("session-digest.digests")).toMatchObject({
      type: "snapshot",
      snapshot: {
        entries: {
          created: {
            "core:session-title:title": "Original",
            "core:session:workspaceId": "default",
            "core:ui-workspace:workspaceRoots": [folder],
          },
        },
      },
    });
    await db.flush();
    expect(await db.read("SELECT id FROM session_catalog WHERE id = ?", "created")).toEqual([
      { id: "created" },
    ]);
  } finally {
    root.dispose();
    await db.close();
  }
});
