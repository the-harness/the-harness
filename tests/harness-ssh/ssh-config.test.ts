import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { addSshConfigHost, listSshConfigHosts } from "../../packages/harness-ssh/src/index.ts";

describe("ssh config host management", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("writes a new host block to ~/.ssh/config and reads it back", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-ssh-config-"));
    dirs.push(root);
    const configPath = join(root, ".ssh", "config");

    await addSshConfigHost(
      {
        alias: "devbox",
        hostName: "10.0.0.42",
        user: "alice",
        port: 2222,
        identityFile: "~/.ssh/id_ed25519",
      },
      configPath,
    );

    const hosts = await listSshConfigHosts(configPath);
    expect(hosts).toEqual([
      {
        alias: "devbox",
        hostName: "10.0.0.42",
        user: "alice",
        port: 2222,
        identityFile: "~/.ssh/id_ed25519",
      },
    ]);

    const raw = await readFile(configPath, "utf8");
    expect(raw).toContain("Host devbox");
    expect(raw).toContain("  HostName 10.0.0.42");
    expect(raw).toContain("  User alice");
    expect(raw).toContain("  Port 2222");
    expect(raw).toContain("  IdentityFile ~/.ssh/id_ed25519");

    const info = await stat(configPath);
    expect(info.mode & 0o777).toBe(0o600);
  });

  it("rejects duplicate host aliases", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-ssh-config-"));
    dirs.push(root);
    const configPath = join(root, ".ssh", "config");

    await addSshConfigHost({ alias: "devbox", hostName: "10.0.0.42" }, configPath);
    await expect(
      addSshConfigHost({ alias: "devbox", hostName: "10.0.0.99" }, configPath),
    ).rejects.toThrow(/already exists/);
  });
});
