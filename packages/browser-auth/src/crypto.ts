import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SecretStorageService } from "@harness/secret-storage";

const CIPHER_PREFIX = "v1:";

function loadOrCreateFallbackKeyFile(extensionId: string): Buffer {
  const dataDir = process.env["HARNESS_DATA_DIR"];
  if (dataDir === ":memory:") {
    return crypto.randomBytes(32);
  }
  const baseDir = dataDir && dataDir.length > 0 ? dataDir : path.join(os.homedir(), ".harness");
  const keyPath = path.join(baseDir, `${extensionId}.dek.key`);
  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });

  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, "utf8").trim();
    const existing = Buffer.from(raw, "base64");
    if (existing.length === 32) {
      try {
        fs.chmodSync(keyPath, 0o600);
      } catch {}
      return existing;
    }
  }

  const fresh = crypto.randomBytes(32);
  const tmpPath = `${keyPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, fresh.toString("base64") + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {}
  fs.renameSync(tmpPath, keyPath);
  return fresh;
}

export function loadOrCreateDek(
  secretStorage: SecretStorageService | undefined,
  extensionId: string,
  keyName: string,
): Buffer {
  if (!secretStorage) {
    return loadOrCreateFallbackKeyFile(extensionId);
  }

  try {
    const existing = secretStorage.get(extensionId, keyName);
    if (existing !== undefined) {
      const buf = Buffer.from(existing, "base64");
      if (buf.length === 32) {
        return buf;
      }
      // Overwrite corrupted non-32-byte key in SecretStorage rather than falling back to an ephemeral key
      const replacement = crypto.randomBytes(32);
      secretStorage.store(extensionId, keyName, replacement.toString("base64"));
      return replacement;
    }

    const fresh = crypto.randomBytes(32);
    const status = secretStorage.store(extensionId, keyName, fresh.toString("base64"), {
      keepExisting: true,
    });
    if (status === "conflict") {
      const raced = secretStorage.get(extensionId, keyName);
      if (raced !== undefined) {
        const buf = Buffer.from(raced, "base64");
        if (buf.length === 32) {
          fresh.fill(0);
          return buf;
        }
        secretStorage.store(extensionId, keyName, fresh.toString("base64"));
      }
    }
    return fresh;
  } catch (err) {
    if (err instanceof Error && /not configured/i.test(err.message)) {
      return loadOrCreateFallbackKeyFile(extensionId);
    }
    throw err;
  }
}

export function encryptSecret(plaintext: string, dek: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", dek, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptSecret(encoded: string, dek: Buffer): string {
  if (!encoded.startsWith(CIPHER_PREFIX)) {
    throw new Error("Unsupported encrypted secret format");
  }
  const rest = encoded.slice(CIPHER_PREFIX.length);
  const parts = rest.split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted secret payload");
  }
  const [ivB64, tagB64, ctB64] = parts;
  const decipher = crypto.createDecipheriv("aes-256-gcm", dek, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}
