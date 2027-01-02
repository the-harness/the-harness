import { expect, it } from "vite-plus/test";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";
import * as auth from "../../packages/auth/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as oauth from "../../packages/oauth2/src/index.ts";
it("retires OAuth2 authorization when DI replaces its owner during a refresh", async () => {
  let requested = false;
  let disconnected = false;
  const { url } = await createHttpFixtureServer((request, response) => {
    request.resume();
    response.on("close", () => {
      disconnected = !response.writableEnded;
    });
    requested = true;
  });

  const root = di.Scope.createRoot();
  try {
    const options = {
      clientId: "harness-test",
      tokenUrl: `${url}/token`,
    };
    root.provide(
      di.createDescriptor(oauth.OAuth2AuthService, {
        ...options,
        accessToken: "original-access",
        refreshToken: "original-refresh",
        expiresAt: 0,
      }),
    );
    const retired = root.get(auth.AuthService);
    if (!(retired instanceof oauth.OAuth2AuthService)) throw new Error("Expected OAuth2 auth");

    const pending = retired.authorize().catch((error: unknown) => error);
    await expect.poll(() => requested).toBe(true);
    root.provide(
      di.createDescriptor(oauth.OAuth2AuthService, { ...options, accessToken: "replacement" }),
    );

    await expect.poll(() => disconnected).toBe(true);
    expect(await pending).toMatchObject({ name: "AbortError" });
    await expect(retired.authorize()).rejects.toMatchObject({ name: "AbortError" });
    expect(retired.getToken()).toBeUndefined();
    expect(() => retired.setToken({ accessToken: "late" })).toThrow(
      "OAuth2 auth service is disposed",
    );
    await expect(root.get(auth.AuthService).authorize()).resolves.toMatchObject({
      headers: { Authorization: "Bearer replacement" },
    });
    const standalone = new oauth.OAuth2AuthService({ ...options, accessToken: "standalone" });
    await expect(standalone.authorize()).resolves.toMatchObject({
      headers: { Authorization: "Bearer standalone" },
    });
  } finally {
    root.dispose();
  }
});
