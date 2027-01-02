import dns from "node:dns/promises";
import net from "node:net";
import type { SsrfPolicy } from "./contract.ts";

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6ToGroups(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0]!;
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1, ::127.0.0.1, 64:ff9b::10.0.0.1)
  let normalized = ip;
  const v4Trail = normalized.match(/:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Trail) {
    const octets = v4Trail[1]!.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = normalized.slice(0, -v4Trail[1]!.length) + `${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (full.length !== 8) return null;
  const groups = full.map((g) => parseInt(g, 16));
  if (groups.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isBlockedIpv6(rawIp: string): boolean {
  const groups = expandIpv6ToGroups(rawIp);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // Unspecified :: and loopback ::1
  const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (allZeroPrefix && g6 === 0 && (g7 === 0 || g7 === 1)) return true;

  // IPv4-compatible ::a.b.c.d (0:0:0:0:0:0:g6:g7)
  if (allZeroPrefix && (g6 !== 0 || g7 !== 0)) {
    return isBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // IPv4-mapped ::ffff:a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // IPv4-translated ::ffff:0:a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // NAT64 well-known prefix 64:ff9b::/96 (and local-use 64:ff9b:1::/48)
  if (g0 === 0x0064 && g1 === 0xff9b) {
    return true;
  }

  // 6to4 2002::/16 (embeds IPv4 in g1:g2)
  if (g0 === 0x2002) {
    return isBlockedIpv4(groupsToIpv4(g1, g2));
  }

  // Teredo 2001:0000::/32
  if (g0 === 0x2001 && g1 === 0x0000) return true;

  // Link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;

  // ULA fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return true;

  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

export function isBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "");
  const kind = net.isIP(clean);
  if (kind === 4) return isBlockedIpv4(clean);
  if (kind === 6) return isBlockedIpv6(clean);
  return true;
}

export type SsrfCheckResult =
  | { readonly ok: true; readonly ips: readonly string[] }
  | { readonly ok: false; readonly reason: string };

export async function checkSsrf(rawUrl: string, policy: SsrfPolicy = {}): Promise<SsrfCheckResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid URL" };
  }

  const proto = parsed.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:" && proto !== "ws:" && proto !== "wss:") {
    return { ok: false, reason: `Disallowed scheme: ${proto}` };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = Number(parsed.port || (proto === "https:" || proto === "wss:" ? 443 : 80));
  const blockedPorts = policy.blockedPorts ?? [];
  const allowLocal =
    Boolean(policy.allowLocalHosts) ||
    process.env.ALLOW_LOCAL_HOSTS === "1" ||
    process.env.ALLOW_LOCAL_HOSTS === "true";

  const isLocalName =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "0.0.0.0" ||
    hostname === "127.0.0.1" ||
    hostname === "::1";

  if (isLocalName && blockedPorts.includes(port)) {
    return { ok: false, reason: `Self-proxy to internal port ${port} is forbidden` };
  }

  if (allowLocal && isLocalName && !blockedPorts.includes(port)) {
    return { ok: true, ips: ["127.0.0.1"] };
  }

  if (isLocalName) {
    return { ok: false, reason: `Blocked local hostname: ${hostname}` };
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      return { ok: false, reason: `Blocked IP address: ${hostname}` };
    }
    return { ok: true, ips: [hostname] };
  }

  // Fresh DNS lookup on every check (no stale cache) so pinned IPs match current DNS
  let records;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `DNS lookup failed for ${hostname}: ${msg}` };
  }

  const ips = records.map((r) => r.address);
  if (ips.length === 0) {
    return { ok: false, reason: `No DNS records for ${hostname}` };
  }

  for (const ip of ips) {
    if (isBlockedIp(ip)) {
      return { ok: false, reason: `Blocked resolved IP ${ip} for ${hostname}` };
    }
  }

  return { ok: true, ips };
}
