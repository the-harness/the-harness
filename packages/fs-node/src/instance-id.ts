import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const CONTAINER_CGROUP_RE = /(docker|containerd|kubepods|podman|lxc|libpod|crio)/i;

export interface ResolveFsInstanceIdOptions {
  readonly stateDir?: string;
  readonly overrideId?: string;
  readonly containerStatePath?: string;
  readonly isContainer?: boolean;
}

async function readTrimmed(filePath: string): Promise<string | undefined> {
  try {
    const content = (await fs.readFile(filePath, "utf-8")).trim();
    return content.length > 0 ? content : undefined;
  } catch {
    return undefined;
  }
}

async function readOrCreateTokenFile(filePath: string): Promise<string | undefined> {
  const existing = await readTrimmed(filePath);
  if (existing) return existing;
  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const generated = randomUUID();
    await fs.writeFile(filePath, `${generated}\n`, { encoding: "utf-8", flag: "wx" });
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return await readTrimmed(filePath);
    }
    return undefined;
  }
}

export async function detectContainerEnvironment(): Promise<boolean> {
  if (process.platform !== "linux") return false;
  if (existsSync("/.dockerenv") || existsSync("/run/.containerenv")) {
    return true;
  }
  if (process.env["container"]?.trim()) {
    return true;
  }
  const cgroup = await readTrimmed("/proc/1/cgroup");
  return cgroup !== undefined && CONTAINER_CGROUP_RE.test(cgroup);
}

async function readContainerRootMountIdentity(): Promise<string> {
  const mountInfo = await readTrimmed("/proc/self/mountinfo");
  if (mountInfo) {
    for (const line of mountInfo.split("\n")) {
      const sepIndex = line.indexOf(" - ");
      if (sepIndex < 0) continue;
      const prefixFields = line.slice(0, sepIndex).split(" ");
      if (prefixFields[4] === "/") {
        return line.slice(sepIndex + 3).trim();
      }
    }
  }
  return "";
}

async function readHostMachineId(): Promise<string> {
  if (process.platform === "linux") {
    return (
      (await readTrimmed("/etc/machine-id")) ??
      (await readTrimmed("/var/lib/dbus/machine-id")) ??
      ""
    );
  }
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
        timeout: 1500,
      });
      const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(stdout);
      return match?.[1]?.trim() ?? "";
    } catch {
      return "";
    }
  }
  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync(
        "reg",
        ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
        { timeout: 1500 },
      );
      const match = /MachineGuid\s+REG_\w+\s+([^\r\n]+)/i.exec(stdout);
      return match?.[1]?.trim() ?? "";
    } catch {
      return "";
    }
  }
  return "";
}

export async function resolveFsInstanceId(
  options: ResolveFsInstanceIdOptions = {},
): Promise<string> {
  if (options.overrideId) return options.overrideId;

  const isContainer = options.isContainer ?? (await detectContainerEnvironment());
  if (isContainer) {
    // Store in container-local rootfs outside $HOME (which is often bind-mounted from host)
    // so container rebuilds always produce a new fsInstanceId while restarts keep it.
    const candidates = options.containerStatePath
      ? [options.containerStatePath]
      : ["/var/tmp/.harness-fs-instance-id", "/tmp/.harness-fs-instance-id"];
    let token: string | undefined;
    for (const candidate of candidates) {
      token = await readOrCreateTokenFile(candidate);
      if (token) break;
    }
    token ??= randomUUID();
    const [mountIdentity, hostname] = await Promise.all([
      readContainerRootMountIdentity(),
      readTrimmed("/etc/hostname"),
    ]);
    const digest = createHash("sha256")
      .update(`container:${token}:${mountIdentity}:${hostname ?? ""}`)
      .digest("hex")
      .slice(0, 24);
    return `fsi_${digest}`;
  }

  const hostCandidates = options.stateDir
    ? [path.join(options.stateDir, "fs-instance-id")]
    : [
        path.join(homedir(), ".harness", "fs-instance-id"),
        path.join(tmpdir(), ".harness-fs-instance-id"),
      ];
  let token: string | undefined;
  for (const candidate of hostCandidates) {
    token = await readOrCreateTokenFile(candidate);
    if (token) break;
  }
  token ??= randomUUID();
  const machineId = await readHostMachineId();
  const digest = createHash("sha256")
    .update(`host:${token}:${machineId}`)
    .digest("hex")
    .slice(0, 24);
  return `fsi_${digest}`;
}
