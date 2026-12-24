import { app, BrowserWindow, dialog, session, shell } from "electron";
import { spawn } from "node:child_process";
import { randomUUID, X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getServerPort, parseServerPort } from "./server-port.mjs";
import { stopChildProcess } from "./stop-server.mjs";

const PREFERRED_PORT_START = 41723;
const PREFERRED_PORT_COUNT = 20;

app.setPath("userData", join(app.getPath("appData"), "Harness"));

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => resolve(true));
    });
  });
}

async function resolveDesktopPort() {
  for (let offset = 0; offset < PREFERRED_PORT_COUNT; offset++) {
    const candidate = PREFERRED_PORT_START + offset;
    if (await isPortAvailable(candidate)) return String(candidate);
  }
  return "0";
}

const root = fileURLToPath(new URL(".", import.meta.url));
const serverRoot = app.isPackaged ? join(process.resourcesPath, "web") : join(root, "..", "web", "dist");
const serverEntry = join(serverRoot, "server", "cli.mjs");
let server;
let window;
let shuttingDown = false;

async function startServer(certsDir) {
  const userDataDir = app.getPath("userData");
  const dataDir = join(userDataDir, "data");
  const portFile = join(userDataDir, "server-port");
  await mkdir(dataDir, { recursive: true });
  if (!existsSync(serverEntry)) throw new Error(`Missing Harness server: ${serverEntry}`);
  const savedPort = parseServerPort(await readFile(portFile, "utf8").catch(() => ""));
  const port = savedPort === undefined ? await resolveDesktopPort() : String(savedPort);
  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    HARNESS_INSTALLED: "1",
    HARNESS_DATA_DIR: dataDir,
    HARNESS_BROWSER_PROXY_CERTS_DIR: certsDir,
    HOST: "127.0.0.1",
    PORT: port,
    HARNESS_PASSWORD: randomUUID(),
  };
  delete childEnv.HARNESS_BROWSER_PROXY_HTTPS;
  server = spawn(process.execPath, [serverEntry, "web"], {
    cwd: serverRoot,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  const url = await new Promise((resolve, reject) => {
    const child = server;
    const timeout = setTimeout(() => reject(new Error("Harness server did not start")), 30_000);
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      const match = output.match(/Harness listening on (http:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    child.stderr.on("data", (chunk) => { output += chunk.toString(); });
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("exit", (code) => {
      if (!shuttingDown) {
        clearTimeout(timeout);
        const reason = port > 0 && output.includes("EADDRINUSE")
          ? `Desktop server port ${port} is already in use. Close the process using it and restart Harness.`
          : `Harness server exited with code ${code}: ${output}`;
        reject(new Error(reason));
      }
    });
  });
  await writeFile(portFile, String(getServerPort(url)), "utf8");
  return url;
}

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE32_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE32_ALPHABET.length; i++) BASE32_REV[BASE32_ALPHABET.charCodeAt(i)] = i;
const SESSION_NONCE_LABEL_RE = /^s-[0-9a-f]{32}$/;
const PARTITION_TAG_LABEL_RE = /^t-[0-9a-f]{16}$/;
const PORT_LABEL_RE = /^pt-([1-9][0-9]{0,4})$/;
const DNS_HOSTNAME_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

function decodeProxyOriginFromHost(host) {
  const prefix = host.slice(0, -".proxy.localhost".length);
  const labels = prefix.split(".").filter(Boolean);
  if (labels.length === 0 || prefix === "host") return null;
  if (labels.length >= 2 && SESSION_NONCE_LABEL_RE.test(labels[labels.length - 1])) labels.pop();
  if (labels.length >= 2 && PARTITION_TAG_LABEL_RE.test(labels[labels.length - 1])) labels.pop();
  const schemeLabel = labels.pop();
  if (schemeLabel !== "s" && schemeLabel !== "h") return null;
  if (labels.length === 0) return null;
  const proto = schemeLabel === "s" ? "https:" : "http:";
  try {
    if (labels[labels.length - 1] === "b32") {
      labels.pop();
      const clean = labels.join("").toLowerCase();
      let bits = 0;
      let val = 0;
      const bytes = [];
      for (let i = 0; i < clean.length; i++) {
        const code = clean.charCodeAt(i);
        if (code >= 128 || BASE32_REV[code] === -1) return null;
        val = (val << 5) | BASE32_REV[code];
        bits += 5;
        if (bits >= 8) {
          bytes.push((val >>> (bits - 8)) & 255);
          bits -= 8;
        }
      }
      const orig = new URL(new TextDecoder().decode(new Uint8Array(bytes)));
      return orig.protocol === proto ? orig : null;
    }
    let portPart = "";
    const pm = labels.length >= 2 ? labels[labels.length - 1].match(PORT_LABEL_RE) : null;
    if (pm) {
      const pNum = Number(pm[1]);
      if (!Number.isInteger(pNum) || pNum < 1 || pNum > 65535) return null;
      labels.pop();
      portPart = `:${pNum}`;
    }
    const origHost = labels.join(".");
    if (!origHost || !DNS_HOSTNAME_RE.test(origHost)) return null;
    return new URL(`${proto}//${origHost}${portPart}`);
  } catch {
    return null;
  }
}

function isLoopbackHostname(host) {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  );
}

function getEffectivePort(parsed) {
  const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  return Number.isInteger(port) && port > 0 ? port : null;
}

function decodeExternalTargetUrl(rawUrl, { harnessPort = null, fromProxy = false } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host.endsWith(".proxy.localhost")) {
    const orig = decodeProxyOriginFromHost(host);
    if (!orig) return null;
    if (orig.protocol !== "http:" && orig.protocol !== "https:") return null;
    if (isLoopbackHostname(orig.hostname.toLowerCase())) return null;
    return `${orig.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  if (isLoopbackHostname(host)) {
    // Proxied pages must never open loopback URLs externally; host UI may open local dev servers except Harness itself
    if (fromProxy) return null;
    if (harnessPort !== null && getEffectivePort(parsed) === harnessPort) return null;
  }
  return parsed.href;
}

const ALLOWED_ELECTRON_PERMISSIONS = new Set(["fullscreen", "clipboard-sanitized-write"]);

function configureSessionSecurity(certsDir) {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_ELECTRON_PERMISSIONS.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return ALLOWED_ELECTRON_PERMISSIONS.has(permission);
  });

  let cachedCa = null;
  const caPath = join(certsDir, "ca.crt");
  const loadLocalCa = () => {
    if (cachedCa) return cachedCa;
    try {
      if (!existsSync(caPath)) return null;
      cachedCa = new X509Certificate(readFileSync(caPath));
      return cachedCa;
    } catch {
      return null;
    }
  };

  // Trust local BrowserProxy CA strictly for *.proxy.localhost; keep OS verification (-3) for all real hosts
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    const host = String(request.hostname || "").toLowerCase();
    if (!host.endsWith(".proxy.localhost")) {
      callback(-3);
      return;
    }
    try {
      const ca = loadLocalCa();
      const pem = request.certificate?.data;
      if (!ca || !pem) {
        callback(-2);
        return;
      }
      const leaf = new X509Certificate(pem);
      const now = Date.now();
      const validTime = now >= leaf.validFromDate.getTime() && now <= leaf.validToDate.getTime();
      if (validTime && leaf.verify(ca.publicKey) && leaf.checkHost(host)) {
        callback(0);
        return;
      }
    } catch {}
    callback(-2);
  });
}

function createWindow(url, certsDir) {
  configureSessionSecurity(certsDir);
  let harnessPort = null;
  try {
    harnessPort = getEffectivePort(new URL(url));
  } catch {}
  window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#1e1e1e",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(({ url: target, referrer }) => {
    let fromProxy = false;
    if (referrer?.url) {
      try {
        fromProxy = new URL(referrer.url).hostname.toLowerCase().endsWith(".proxy.localhost");
      } catch {}
    }
    const safeUrl = decodeExternalTargetUrl(target, { harnessPort, fromProxy });
    if (safeUrl) void shell.openExternal(safeUrl);
    return { action: "deny" };
  });
  void window.loadURL(url);
  window.on("closed", () => { window = undefined; void stopServer(); });
}

async function stopServer() {
  const child = server;
  server = undefined;
  await stopChildProcess(child);
}

app.whenReady().then(async () => {
  const certsDir = join(app.getPath("userData"), "data", "browser-proxy-certs");
  try { createWindow(await startServer(certsDir), certsDir); }
  catch (error) {
    await dialog.showMessageBox({ type: "error", title: "Harness failed to start", message: String(error) });
    app.quit();
  }
});
app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  if (shuttingDown) return;
  shuttingDown = true;
  event.preventDefault();
  void stopServer().finally(() => app.quit());
});
