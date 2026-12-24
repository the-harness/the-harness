import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("keeps OAuth2 token changes behind the scoped auth service", async () => {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ access_token: "refreshed", expires_in: 3600 }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const modules = await createHarnessModules();
    try {
      const [di, oauth, authModule] = await Promise.all([
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/oauth2/src/index.ts")>(
          "/packages/oauth2/src/index.ts",
        ),
        modules.load<typeof import("../../packages/auth/src/index.ts")>("/packages/auth/src/index.ts"),
      ]);
      const scope = di.Scope.createRoot();
      try {
        scope.provide(
          di.createDescriptor(oauth.OAuth2AuthService, {
            clientId: "harness-test",
            tokenUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`,
            accessToken: "initial",
          }),
        );
        const auth = scope.get(authModule.AuthService);
        if (!(auth instanceof oauth.OAuth2AuthService)) throw new Error("Expected OAuth2 auth");
        const authorize = async () => (await auth.authorize()).headers["Authorization"];

        expect(Reflect.set(auth.getToken()!, "accessToken", "changed initial")).toBe(false);
        expect(await authorize()).toBe("Bearer initial");

        const supplied = { accessToken: "supplied" };
        auth.setToken(supplied);
        supplied.accessToken = "changed by caller";
        expect(await authorize()).toBe("Bearer supplied");
        expect(Reflect.set(auth.getToken()!, "accessToken", "changed snapshot")).toBe(false);

        auth.setToken({ accessToken: "expired", refreshToken: "refresh", expiresAt: 0 });
        expect(await authorize()).toBe("Bearer refreshed");
        expect(Reflect.set(auth.getToken()!, "accessToken", "changed refreshed")).toBe(false);
        expect(await authorize()).toBe("Bearer refreshed");
      } finally {
        scope.dispose();
      }
    } finally {
      await modules.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
