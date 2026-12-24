// Reversible, DNS-safe, label-preserving origin codec for *.proxy.localhost.
// Layout:
//   Normal DNS/IPv4: <hostname>[.pt-<port>].<s|h>[.t-<16hex>].<sessionNonce>.proxy.localhost
//   Fallback (IPv6/long/special): <b32>.b32.<s|h>[.t-<16hex>].<sessionNonce>.proxy.localhost
// Pure browser-safe (zero Node.js imports) so both server and client prelude share one implementation.

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const REVERSE = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) {
  REVERSE[ALPHABET.charCodeAt(i)] = i;
}

export const PROXY_SUFFIX = ".proxy.localhost";
// Only selects the byte-preserving response. Chromium checks the actual integrity metadata.
export function withIntegrityHint(url: string): string {
  const value = url.trim();
  if (!value || value.startsWith("#") || /^(?!https?:)[a-z][a-z0-9+.-]*:/i.test(value)) return url;
  const hash = value.indexOf("#");
  const path = hash < 0 ? value : value.slice(0, hash);
  return path + (path.includes("?") ? "&" : "?") + "__harness_sri=1" + value.slice(path.length);
}

export function withoutIntegrityHint(url: string): string {
  return url.replace(/[?&]__harness_sri=1(?=#|$)/, "");
}

const MAX_LABEL_LEN = 60;
const MAX_DNS_NAME_LEN = 253;
export const SESSION_NONCE_LABEL_RE = /^s-[0-9a-f]{32}$/;
export const PARTITION_TAG_LABEL_RE = /^t-[0-9a-f]{16}$/;
const PORT_LABEL_RE = /^pt-([1-9][0-9]{0,4})$/;
const DNS_HOSTNAME_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

export interface DecodedProxyHost {
  readonly origin: string;
  readonly partitionTag: string | null;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function base32Encode(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(str: string): string {
  const clean = str.toLowerCase().replace(/\./g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    if (code >= 128 || REVERSE[code] === -1) {
      throw new Error(`Invalid base32 character at index ${i}`);
    }
    value = (value << 5) | REVERSE[code]!;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function chunkBase32(b32: string): string {
  if (b32.length <= MAX_LABEL_LEN) return b32;
  const labels: string[] = [];
  for (let i = 0; i < b32.length; i += MAX_LABEL_LEN) {
    labels.push(b32.slice(i, i + MAX_LABEL_LEN));
  }
  return labels.join(".");
}

function canEncodeDirectLabels(hostname: string, extraSuffixLen: number): boolean {
  if (!hostname || hostname === "host" || hostname.endsWith(PROXY_SUFFIX)) return false;
  if (!DNS_HOSTNAME_RE.test(hostname)) return false;
  const labels = hostname.split(".");
  for (const label of labels) {
    if (!label || label.length > 63) return false;
  }
  const last = labels[labels.length - 1]!;
  if (
    last === "b32" ||
    PORT_LABEL_RE.test(last) ||
    PARTITION_TAG_LABEL_RE.test(last) ||
    SESSION_NONCE_LABEL_RE.test(last)
  ) {
    return false;
  }
  return hostname.length + extraSuffixLen <= MAX_DNS_NAME_LEN;
}

export function encodeOrigin(origin: string, partitionTag?: string): string {
  const parsed = new URL(origin);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported origin protocol: ${parsed.protocol}`);
  }
  const schemeLabel = parsed.protocol === "https:" ? "s" : "h";
  const portPart = parsed.port ? `.pt-${parsed.port}` : "";
  const normPart =
    partitionTag && PARTITION_TAG_LABEL_RE.test(partitionTag.toLowerCase())
      ? `.${partitionTag.toLowerCase()}`
      : "";
  const host = parsed.hostname.toLowerCase();
  // Reserve length for .pt-<port>.<s|h>[.<t-16hex>].<s-32hex>.proxy.localhost
  const extraLen = portPart.length + 2 + normPart.length + 35 + PROXY_SUFFIX.length;
  if (canEncodeDirectLabels(host, extraLen)) {
    return `${host}${portPart}.${schemeLabel}${normPart}`;
  }
  const b32 = chunkBase32(base32Encode(parsed.origin.toLowerCase()));
  return `${b32}.b32.${schemeLabel}${normPart}`;
}

export function decodeOriginInfo(encoded: string): DecodedProxyHost {
  const labels = encoded.toLowerCase().split(".").filter(Boolean);
  if (labels.length === 0) {
    throw new Error("Empty encoded origin");
  }

  let partitionTag: string | null = null;
  if (labels.length >= 2 && PARTITION_TAG_LABEL_RE.test(labels[labels.length - 1]!)) {
    partitionTag = labels.pop()!;
  }

  const schemeLabel = labels[labels.length - 1];
  if (schemeLabel !== "s" && schemeLabel !== "h") {
    throw new Error(`Missing or invalid scheme label in encoded origin: ${encoded}`);
  }
  labels.pop();
  if (labels.length === 0) {
    throw new Error(`Missing host in encoded origin: ${encoded}`);
  }
  const proto = schemeLabel === "s" ? "https:" : "http:";

  if (labels[labels.length - 1] === "b32") {
    labels.pop();
    if (labels.length === 0) throw new Error("Empty base32 payload");
    const u = new URL(base32Decode(labels.join(".")));
    if (u.protocol !== proto) {
      throw new Error(`Scheme mismatch in encoded origin: ${u.protocol} !== ${proto}`);
    }
    return { origin: u.origin, partitionTag };
  }

  let portPart = "";
  const maybePort = labels.length >= 2 ? labels[labels.length - 1]!.match(PORT_LABEL_RE) : null;
  if (maybePort) {
    const portNum = Number(maybePort[1]);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(`Invalid port in encoded origin: ${maybePort[1]}`);
    }
    labels.pop();
    portPart = `:${portNum}`;
  }

  const host = labels.join(".");
  if (!host || !DNS_HOSTNAME_RE.test(host)) {
    throw new Error(`Invalid hostname in encoded origin: ${host}`);
  }
  const u = new URL(`${proto}//${host}${portPart}`);
  return { origin: u.origin, partitionTag };
}

export function decodeOrigin(encoded: string): string {
  return decodeOriginInfo(encoded).origin;
}

export function extractEncodedFromHost(
  hostHeader: string | undefined,
  expectedSessionNonce?: string,
): string | null {
  if (!hostHeader) return null;
  const hostname = hostHeader.split(":")[0]!.toLowerCase();
  if (!hostname.endsWith(PROXY_SUFFIX)) return null;
  let prefix = hostname.slice(0, -PROXY_SUFFIX.length);
  if (!prefix || prefix === "host") return null;

  if (expectedSessionNonce) {
    const expected = expectedSessionNonce.toLowerCase();
    const dotIdx = prefix.lastIndexOf(".");
    if (dotIdx <= 0) return null;
    const nonceLabel = prefix.slice(dotIdx + 1);
    if (!timingSafeEqualStr(nonceLabel, expected)) return null;
    prefix = prefix.slice(0, dotIdx);
    if (!prefix || prefix === "host") return null;
    return prefix;
  }

  const dotIdx = prefix.lastIndexOf(".");
  if (dotIdx > 0 && SESSION_NONCE_LABEL_RE.test(prefix.slice(dotIdx + 1))) {
    prefix = prefix.slice(0, dotIdx);
  }
  if (!prefix || prefix === "host") return null;
  return prefix;
}

export function decodeProxyHostInfo(
  hostHeader: string | undefined,
  expectedSessionNonce?: string,
): DecodedProxyHost | null {
  const encoded = extractEncodedFromHost(hostHeader, expectedSessionNonce);
  if (!encoded) return null;
  try {
    return decodeOriginInfo(encoded);
  } catch {
    return null;
  }
}

export function decodeProxyHost(
  hostHeader: string | undefined,
  expectedSessionNonce?: string,
): string | null {
  return decodeProxyHostInfo(hostHeader, expectedSessionNonce)?.origin ?? null;
}

export function buildProxyWildcardOrigin(options: {
  readonly proxyPort: number;
  readonly proxyScheme?: "http:" | "https:";
  readonly ws?: boolean;
  readonly sessionNonce?: string;
  readonly partitionTag?: string | null;
  readonly schemeFilter?: "s" | "h";
  readonly hostSuffix?: string;
  readonly port?: number;
}): string {
  const {
    proxyPort,
    proxyScheme = "http:",
    ws = false,
    sessionNonce,
    partitionTag,
    schemeFilter,
    hostSuffix,
    port,
  } = options;
  const isHttps = proxyScheme === "https:";
  const proto = ws ? (isHttps ? "wss:" : "ws:") : isHttps ? "https:" : "http:";
  const parts: string[] = ["*"];
  if (hostSuffix) parts.push(hostSuffix.toLowerCase());
  if (port && Number.isInteger(port) && port >= 1 && port <= 65535) {
    parts.push(`pt-${port}`);
  }
  if (schemeFilter) parts.push(schemeFilter);
  if (partitionTag && PARTITION_TAG_LABEL_RE.test(partitionTag.toLowerCase())) {
    parts.push(partitionTag.toLowerCase());
  }
  if (sessionNonce) parts.push(sessionNonce.toLowerCase());
  return `${proto}//${parts.join(".")}${PROXY_SUFFIX}:${proxyPort}`;
}

export function toProxyOrigin(
  targetOrigin: string,
  proxyPort: number,
  ws = false,
  proxyScheme: "http:" | "https:" = "http:",
  sessionNonce?: string,
  partitionTag?: string | null,
): string {
  const encoded = encodeOrigin(targetOrigin, partitionTag ?? undefined);
  const isHttps = proxyScheme === "https:";
  const proto = ws ? (isHttps ? "wss:" : "ws:") : isHttps ? "https:" : "http:";
  const noncePart = sessionNonce ? `.${sessionNonce.toLowerCase()}` : "";
  return `${proto}//${encoded}${noncePart}${PROXY_SUFFIX}:${proxyPort}`;
}

export function toProxyUrl(
  rawUrl: string,
  baseUrl: string | null,
  proxyPort: number,
  proxyScheme: "http:" | "https:" = "http:",
  sessionNonce?: string,
  partitionTag?: string | null,
): string {
  if (!rawUrl) return rawUrl;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("about:")
  ) {
    return rawUrl;
  }

  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
  } catch {
    return rawUrl;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return rawUrl;
  if (parsed.hostname.endsWith(PROXY_SUFFIX)) {
    return rawUrl;
  }

  const proxyOrigin = toProxyOrigin(
    parsed.origin,
    proxyPort,
    false,
    proxyScheme,
    sessionNonce,
    partitionTag,
  );
  return `${proxyOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function fromProxyUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const origOrigin = decodeProxyHost(parsed.hostname);
    if (!origOrigin) return rawUrl;
    return `${origOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return rawUrl;
  }
}

export function isAbsoluteOrProtocolRelative(urlStr: string): boolean {
  if (!urlStr) return false;
  const t = urlStr.trim();
  return t.startsWith("http://") || t.startsWith("https://") || t.startsWith("//");
}
