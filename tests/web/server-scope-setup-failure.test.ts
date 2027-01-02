import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as di from "../../packages/di/src/index.ts";
import type { Scope } from "../../packages/di/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("disposes the server root scope when its setup throws", () => {
  stubServerEnv({ HARNESS_SECRET_STORAGE_KEY_FILE: join(tmpdir(), "harness-missing-secret-key") });
  const created: Scope[] = [];
  const createRoot = di.Scope.createRoot.bind(di.Scope);
  const spy = vi.spyOn(di.Scope, "createRoot").mockImplementation((options) => {
    const root = createRoot(options);
    created.push(root);
    return root;
  });
  try {
    expect(() => web.createServerScope()).toThrow(/ENOENT/);
  } finally {
    spy.mockRestore();
  }
  expect(created).toHaveLength(1);
  expect(created[0]!.isDisposed).toBe(true);
});
