import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";

const ENVELOPE_VERSION = 0x01;
const HKDF_INFO = Buffer.from("harness-telemetry-v1", "utf8");
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

const SECP256K1_P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const SECP256K1_GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

export interface NostrEvent {
  readonly id: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly sig: string;
}

export function generateKeypair(): { readonly publicKeyHex: string; readonly privateKeyHex: string } {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  return {
    publicKeyHex: spki.subarray(X25519_SPKI_PREFIX.length).toString("hex"),
    privateKeyHex: pkcs8.subarray(X25519_PKCS8_PREFIX.length).toString("hex"),
  };
}

export function encryptEnvelope(plaintext: string, recipientPublicKeyHex: string): string {
  const recipientRaw = Buffer.from(recipientPublicKeyHex, "hex");
  if (recipientRaw.length !== 32) {
    throw new Error("Expected 32-byte hex X25519 recipient public key");
  }
  const recipientKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, recipientRaw]),
    format: "der",
    type: "spki",
  });
  const ephemeral = generateKeyPairSync("x25519");
  const ephemeralPub = ephemeral.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(X25519_SPKI_PREFIX.length);
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientKey });
  const symKey = Buffer.from(hkdfSync("sha256", shared, ephemeralPub, HKDF_INFO, 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("chacha20-poly1305", symKey, nonce, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([ENVELOPE_VERSION]), ephemeralPub, nonce, tag, ciphertext]).toString(
    "base64",
  );
}

export function decryptEnvelope(encoded: string, recipientPrivateKeyHex: string): string {
  const raw = Buffer.from(encoded, "base64");
  if (raw.length < 1 + 32 + 12 + 16 || raw[0] !== ENVELOPE_VERSION) {
    throw new Error("Unsupported telemetry envelope");
  }
  const recipientRaw = Buffer.from(recipientPrivateKeyHex, "hex");
  if (recipientRaw.length !== 32) {
    throw new Error("Expected 32-byte hex X25519 recipient private key");
  }
  const ephemeralPub = raw.subarray(1, 33);
  const nonce = raw.subarray(33, 45);
  const tag = raw.subarray(45, 61);
  const ciphertext = raw.subarray(61);

  const recipientKey = createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, recipientRaw]),
    format: "der",
    type: "pkcs8",
  });
  const ephemeralKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, ephemeralPub]),
    format: "der",
    type: "spki",
  });
  const shared = diffieHellman({ privateKey: recipientKey, publicKey: ephemeralKey });
  const symKey = Buffer.from(hkdfSync("sha256", shared, ephemeralPub, HKDF_INFO, 32));
  const decipher = createDecipheriv("chacha20-poly1305", symKey, nonce, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function mod(a: bigint, m: bigint): bigint {
  const res = a % m;
  return res >= 0n ? res : res + m;
}

function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = mod(result * b, m);
    b = mod(b * b, m);
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, m: bigint): bigint {
  return modPow(a, m - 2n, m);
}

type Point = readonly [bigint, bigint] | null;

function pointAdd(p1: Point, p2: Point): Point {
  if (!p1) return p2;
  if (!p2) return p1;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  if (x1 === x2 && y1 !== y2) return null;
  const lam =
    x1 === x2
      ? mod(3n * x1 * x1 * modInv(2n * y1, SECP256K1_P), SECP256K1_P)
      : mod((y2 - y1) * modInv(x2 - x1, SECP256K1_P), SECP256K1_P);
  const x3 = mod(lam * lam - x1 - x2, SECP256K1_P);
  const y3 = mod(lam * (x1 - x3) - y1, SECP256K1_P);
  return [x3, y3];
}

function pointMul(k: bigint, point: readonly [bigint, bigint]): Point {
  let r: Point = null;
  let addend: Point = point;
  let scalar = k;
  while (scalar > 0n) {
    if (scalar & 1n) r = pointAdd(r, addend);
    addend = pointAdd(addend, addend);
    scalar >>= 1n;
  }
  return r;
}

function intToBytes32(n: bigint): Buffer {
  return Buffer.from(n.toString(16).padStart(64, "0"), "hex");
}

function taggedHash(tag: string, data: Buffer): Buffer {
  const tagHash = createHash("sha256").update(tag, "utf8").digest();
  return createHash("sha256").update(tagHash).update(tagHash).update(data).digest();
}

function signBip340(msg32: Buffer, privKey: bigint): Buffer {
  const p = pointMul(privKey, [SECP256K1_GX, SECP256K1_GY]);
  if (!p) throw new Error("Invalid private key");
  const d = (p[1] & 1n) === 0n ? privKey : SECP256K1_N - privKey;
  const pxBytes = intToBytes32(p[0]);
  const aux = randomBytes(32);
  const t = intToBytes32(d ^ BigInt(`0x${taggedHash("BIP0340/aux", aux).toString("hex")}`));
  const rand = taggedHash("BIP0340/nonce", Buffer.concat([t, pxBytes, msg32]));
  const k0 = mod(BigInt(`0x${rand.toString("hex")}`), SECP256K1_N);
  if (k0 === 0n) throw new Error("Nonce generation failed");
  const rPoint = pointMul(k0, [SECP256K1_GX, SECP256K1_GY]);
  if (!rPoint) throw new Error("Invalid nonce point");
  const k = (rPoint[1] & 1n) === 0n ? k0 : SECP256K1_N - k0;
  const rxBytes = intToBytes32(rPoint[0]);
  const eHash = taggedHash("BIP0340/challenge", Buffer.concat([rxBytes, pxBytes, msg32]));
  const e = mod(BigInt(`0x${eHash.toString("hex")}`), SECP256K1_N);
  const s = mod(k + e * d, SECP256K1_N);
  return Buffer.concat([rxBytes, intToBytes32(s)]);
}

function randomSecp256k1Key(): { readonly priv: bigint; readonly pubHex: string } {
  while (true) {
    const candidate = BigInt(`0x${randomBytes(32).toString("hex")}`);
    if (candidate <= 0n || candidate >= SECP256K1_N) continue;
    const point = pointMul(candidate, [SECP256K1_GX, SECP256K1_GY]);
    if (!point) continue;
    return { priv: candidate, pubHex: intToBytes32(point[0]).toString("hex") };
  }
}

export function createEphemeralNostrEvent(
  content: string,
  tags: readonly (readonly string[])[],
  kind = 1,
): NostrEvent {
  const { priv, pubHex } = randomSecp256k1Key();
  // Round timestamp to nearest minute to avoid leaking exact launch timing.
  const created_at = Math.floor(Date.now() / 60_000) * 60;
  const serialized = JSON.stringify([0, pubHex, created_at, kind, tags, content]);
  const idBytes = createHash("sha256").update(serialized, "utf8").digest();
  const sigBytes = signBip340(idBytes, priv);
  return {
    id: idBytes.toString("hex"),
    pubkey: pubHex,
    created_at,
    kind,
    tags,
    content,
    sig: sigBytes.toString("hex"),
  };
}
