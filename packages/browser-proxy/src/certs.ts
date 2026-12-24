import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Strict DNS hostname pattern preventing OpenSSL SAN config injection (SEC)
const SAFE_PROXY_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.proxy\.localhost$/i;

function isValidProxyHostname(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (host === "localhost") return true;
  return SAFE_PROXY_HOST_RE.test(host);
}

interface CaPaths {
  readonly caKeyPath: string;
  readonly caCertPath: string;
}

function ensureCa(certsDir: string): CaPaths {
  fs.mkdirSync(certsDir, { recursive: true, mode: 0o700 });
  const caKeyPath = path.join(certsDir, "ca.key");
  const caCertPath = path.join(certsDir, "ca.crt");
  const caExtPath = path.join(certsDir, "ca.ext");

  if (!fs.existsSync(caKeyPath) || !fs.existsSync(caCertPath)) {
    execFileSync("openssl", ["genrsa", "-out", caKeyPath, "2048"], { stdio: "ignore" });
    fs.chmodSync(caKeyPath, 0o600);

    const caConf = [
      "[req]",
      "distinguished_name = req_distinguished_name",
      "x509_extensions = v3_ca",
      "prompt = no",
      "",
      "[req_distinguished_name]",
      "CN = Harness BrowserProxy Local CA",
      "",
      "[v3_ca]",
      "basicConstraints = critical, CA:TRUE, pathlen:0",
      "keyUsage = critical, keyCertSign, cRLSign",
      "nameConstraints = critical, permitted;DNS:.proxy.localhost, permitted;DNS:localhost, excluded;IP:0.0.0.0/0.0.0.0, excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0",
    ].join("\n");
    fs.writeFileSync(caExtPath, caConf, { encoding: "utf8", mode: 0o600 });

    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-new",
        "-nodes",
        "-key",
        caKeyPath,
        "-sha256",
        "-days",
        "365",
        "-out",
        caCertPath,
        "-config",
        caExtPath,
      ],
      { stdio: "ignore" },
    );
  } else {
    try {
      fs.chmodSync(caKeyPath, 0o600);
    } catch {}
  }

  return { caKeyPath, caCertPath };
}

async function mintLeafCertAsync(
  hostname: string,
  opts: { readonly caKeyPath: string; readonly caCertPath: string; readonly certsDir: string },
): Promise<{ readonly key: Buffer; readonly cert: Buffer }> {
  if (!isValidProxyHostname(hostname)) {
    throw new Error(`Invalid SNI hostname: ${hostname}`);
  }
  const tmpId = crypto.randomBytes(6).toString("hex");
  const tmpDir = path.join(os.tmpdir(), `harness-proxy-sni-${tmpId}`);
  await fsp.mkdir(tmpDir, { recursive: true, mode: 0o700 });

  const keyPath = path.join(tmpDir, "leaf.key");
  const csrPath = path.join(tmpDir, "leaf.csr");
  const certPath = path.join(tmpDir, "leaf.crt");
  const extPath = path.join(tmpDir, "leaf.ext");

  try {
    await execFileAsync("openssl", ["genrsa", "-out", keyPath, "2048"]);
    await execFileAsync("openssl", [
      "req",
      "-new",
      "-key",
      keyPath,
      "-out",
      csrPath,
      "-subj",
      `/CN=${hostname.slice(0, 60)}`,
    ]);

    const extContent = [
      "authorityKeyIdentifier=keyid,issuer",
      "basicConstraints=CA:FALSE",
      "keyUsage = digitalSignature, nonRepudiation, keyEncipherment, dataEncipherment",
      "extendedKeyUsage = serverAuth",
      "subjectAltName = @alt_names",
      "",
      "[alt_names]",
      `DNS.1 = ${hostname}`,
      "DNS.2 = localhost",
      "DNS.3 = *.proxy.localhost",
    ].join("\n");
    await fsp.writeFile(extPath, extContent, "utf8");

    const serialPath = path.join(opts.certsDir, "ca.srl");
    const serialArgs = fs.existsSync(serialPath)
      ? ["-CAserial", serialPath]
      : ["-CAcreateserial", "-CAserial", serialPath];

    await execFileAsync("openssl", [
      "x509",
      "-req",
      "-in",
      csrPath,
      "-CA",
      opts.caCertPath,
      "-CAkey",
      opts.caKeyPath,
      ...serialArgs,
      "-out",
      certPath,
      "-days",
      "365",
      "-sha256",
      "-extfile",
      extPath,
    ]);

    const [key, cert] = await Promise.all([fsp.readFile(keyPath), fsp.readFile(certPath)]);
    return { key, cert };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function createSniTlsOptions(certsDir: string): tls.TlsOptions {
  const { caKeyPath, caCertPath } = ensureCa(certsDir);
  const keyPath = path.join(certsDir, "server.key");
  const certPath = path.join(certsDir, "server.crt");

  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    const tmpDir = path.join(os.tmpdir(), `harness-proxy-init-${crypto.randomBytes(6).toString("hex")}`);
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    try {
      const csrPath = path.join(tmpDir, "leaf.csr");
      const extPath = path.join(tmpDir, "leaf.ext");
      execFileSync("openssl", ["genrsa", "-out", keyPath, "2048"], { stdio: "ignore" });
      fs.chmodSync(keyPath, 0o600);
      execFileSync("openssl", ["req", "-new", "-key", keyPath, "-out", csrPath, "-subj", "/CN=host.proxy.localhost"], { stdio: "ignore" });
      fs.writeFileSync(
        extPath,
        "authorityKeyIdentifier=keyid,issuer\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:host.proxy.localhost,DNS:localhost,DNS:*.proxy.localhost\n",
        "utf8",
      );
      execFileSync(
        "openssl",
        ["x509", "-req", "-in", csrPath, "-CA", caCertPath, "-CAkey", caKeyPath, "-CAcreateserial", "-out", certPath, "-days", "365", "-sha256", "-extfile", extPath],
        { stdio: "ignore" },
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } else {
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {}
  }

  const baseKey = fs.readFileSync(keyPath);
  const baseCert = fs.readFileSync(certPath);
  const baseCtx = tls.createSecureContext({ key: baseKey, cert: baseCert });
  const sniCache = new Map<string, Promise<tls.SecureContext>>();
  const MAX_SNI_CACHE = 200;
  // Serialize OpenSSL CA serial file updates across concurrent SNI handshakes
  let signQueue: Promise<unknown> = Promise.resolve();

  return {
    key: baseKey,
    cert: baseCert,
    SNICallback(servername: string, cb: (err: Error | null, ctx?: tls.SecureContext) => void) {
      const host = String(servername || "").toLowerCase();
      if (!isValidProxyHostname(host)) {
        cb(null, baseCtx);
        return;
      }

      let pending = sniCache.get(host);
      if (!pending) {
        const queued = signQueue
          .catch(() => {})
          .then(() => mintLeafCertAsync(host, { caKeyPath, caCertPath, certsDir }))
          .then((leaf) => tls.createSecureContext({ key: leaf.key, cert: leaf.cert }))
          .catch(() => baseCtx);
        signQueue = queued;
        pending = queued;
        if (sniCache.size >= MAX_SNI_CACHE) {
          const oldest = sniCache.keys().next().value;
          if (oldest !== undefined) sniCache.delete(oldest);
        }
        sniCache.set(host, pending);
      }

      pending.then(
        (ctx) => cb(null, ctx),
        () => cb(null, baseCtx),
      );
    },
  };
}
