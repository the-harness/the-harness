import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { serveStaticDist } from "../../packages/http-access-control/src/index.ts";

it("returns 404 for missing static assets while falling back to index.html for SPA routes", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const distDir = await mkdtemp(join(artifacts, "static-dist-"));
  await mkdir(join(distDir, "assets"), { recursive: true });
  await writeFile(join(distDir, "index.html"), "<!doctype html><html><body>SPA</body></html>");
  await writeFile(join(distDir, "assets", "app.js"), "console.log('ok');");

  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    await serveStaticDist(pathname, req, res, { distDir, csp: "default-src 'self'" });
  });

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected numeric server address");
    const origin = `http://127.0.0.1:${address.port}`;

    const existingAsset = await fetch(`${origin}/assets/app.js`);
    expect(existingAsset.status).toBe(200);
    expect(existingAsset.headers.get("content-type")).toContain("application/javascript");
    expect(await existingAsset.text()).toBe("console.log('ok');");

    const missingAsset = await fetch(`${origin}/assets/missing.js`);
    expect(missingAsset.status).toBe(404);

    const missingFavicon = await fetch(`${origin}/favicon.ico`);
    expect(missingFavicon.status).toBe(404);

    const spaRoute = await fetch(`${origin}/sessions/123`, {
      headers: { accept: "text/html" },
    });
    expect(spaRoute.status).toBe(200);
    expect(spaRoute.headers.get("content-type")).toContain("text/html");
    expect(spaRoute.headers.get("content-security-policy")).toBe("default-src 'self'");
    expect(await spaRoute.text()).toContain("SPA");

    const postRoute = await fetch(`${origin}/sessions/123`, { method: "POST" });
    expect(postRoute.status).toBe(404);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(distDir, { recursive: true, force: true });
  }
});
