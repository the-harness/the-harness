import { describe, expect, it } from "vite-plus/test";
import { buildSshArgs } from "../../packages/transport-ssh/src/index.ts";

describe("buildSshArgs", () => {
  it("includes ServerAliveInterval and ServerAliveCountMax keepalive defaults", () => {
    const args = buildSshArgs({ host: "example.com" }, "harness-stdio");
    expect(args).toEqual([
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      "example.com",
      "harness-stdio",
    ]);
  });

  it("places caller sshOptions before keepalive defaults so OpenSSH honors overrides", () => {
    const args = buildSshArgs(
      {
        host: "example.com",
        port: 2222,
        identityFile: "/tmp/id_ed25519",
        sshOptions: ["-o", "ServerAliveInterval=60", "-o", "ServerAliveCountMax=5"],
      },
      "harness-stdio",
    );
    const customIntervalIdx = args.indexOf("ServerAliveInterval=60");
    const defaultIntervalIdx = args.indexOf("ServerAliveInterval=15");
    expect(customIntervalIdx).toBeGreaterThan(-1);
    expect(defaultIntervalIdx).toBeGreaterThan(customIntervalIdx);
  });
});
