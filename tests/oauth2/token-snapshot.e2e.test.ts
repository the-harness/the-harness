import { expect, it } from "vite-plus/test";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";
import * as authModule from "../../packages/auth/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as oauth from "../../packages/oauth2/src/index.ts";
it("keeps OAuth2 token changes behind the scoped auth service", async () => {
  const { url } = await createHttpFixtureServer((request, response) => {
    request.resume();
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ access_token: "refreshed", expires_in: 3600 }));
  });

  const scope = di.Scope.createRoot();
  try {
    scope.provide(
      di.createDescriptor(oauth.OAuth2AuthService, {
        clientId: "harness-test",
        tokenUrl: `${url}/token`,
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
});
