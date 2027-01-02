import crypto from "node:crypto";
import net from "node:net";
import { RewritingStream } from "parse5-html-rewriting-stream";
import { transform as lightningTransform } from "lightningcss";
import { getDomain } from "tldts";
import type { JsRewriteCache } from "@harness/browser-ast";
import type { ClientCookieSyncRecord } from "@harness/browser-cookie/contract";
import {
  PROXY_SUFFIX,
  withIntegrityHint,
  buildProxyWildcardOrigin,
  decodeProxyHostInfo,
  isAbsoluteOrProtocolRelative,
  toProxyOrigin,
  toProxyUrl,
} from "./origin-codec.ts";

export interface SpoofedNavigatorProfile {
  readonly userAgent: string;
  readonly appVersion: string;
  readonly brands: ReadonlyArray<{ readonly brand: string; readonly version: string }>;
  readonly fullVersionList: ReadonlyArray<{ readonly brand: string; readonly version: string }>;
  readonly uaFullVersion: string;
  readonly mobile: boolean;
  readonly platform: string;
}

const STRIP_RESPONSE_HEADERS = new Set([
  "x-frame-options",
  "content-security-policy-report-only",
  "x-content-security-policy",
  "x-webkit-csp",
  "cross-origin-embedder-policy",
  "strict-transport-security",
  "alt-svc",
  "report-to",
  "reporting-endpoints",
  "nel",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
]);

const HTTP_RESTRICTIVE_PERMISSIONS_POLICY = [
  "camera=()",
  "microphone=()",
  "geolocation=()",
  "usb=()",
  "serial=()",
  "hid=()",
  "bluetooth=()",
  "midi=()",
  "display-capture=()",
  "clipboard-read=()",
  "clipboard-write=()",
  "publickey-credentials-get=()",
  "payment=()",
  "screen-wake-lock=()",
  "xr-spatial-tracking=()",
].join(", ");

const URL_ATTRS = new Set([
  "href",
  "src",
  "action",
  "poster",
  "data",
  "formaction",
  "cite",
  "background",
  "xlink:href",
]);

const EMBED_FRAME_TAGS = new Set(["iframe", "frame", "object", "embed"]);
const SRCSET_ATTRS = new Set(["srcset", "imagesrcset"]);
const TARGET_TAGS = new Set(["a", "form", "area", "base"]);

const JS_SCRIPT_TYPES = new Set([
  "",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/ecmascript",
  "application/ecmascript",
  "module",
]);

const EMBED_CSP_DIRECTIVES = new Set(["default-src", "frame-src", "child-src", "object-src"]);
const WILDCARD_HOST_RE = /^(?:(https?|wss?):\/\/)?\*\.([a-z0-9.-]+?)(?::(\d+|\*))?(\/.*)?$/i;
const VALID_DNS_SUFFIX_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

export function getRegistrableSiteDomain(hostname: string): string {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || net.isIP(h) !== 0) return h;
  return (getDomain(h, { allowPrivateDomains: true }) || h).toLowerCase();
}

export function isSameSiteOrigin(aOrigin: string, bOrigin: string): boolean {
  try {
    const a = new URL(aOrigin);
    const b = new URL(bOrigin);
    if (a.protocol !== b.protocol) return false;
    return getRegistrableSiteDomain(a.hostname) === getRegistrableSiteDomain(b.hostname);
  } catch {
    return false;
  }
}

export function computePartitionTag(topOrigin: string): string {
  try {
    const u = new URL(topOrigin);
    const key = `${u.protocol.toLowerCase()}//${getRegistrableSiteDomain(u.hostname)}`;
    return `t-${crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 16)}`;
  } catch {
    return `t-${crypto.createHash("sha256").update(topOrigin.toLowerCase(), "utf8").digest("hex").slice(0, 16)}`;
  }
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeClearSiteDataHeader(rawVal: string | string[]): string | null {
  const joined = Array.isArray(rawVal) ? rawVal.join(", ") : rawVal;
  const rawTokens = joined
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const tok of rawTokens) {
    const lower = tok.toLowerCase();
    // Handle "cookies" server-side in cookieJar only; forwarding it to Chromium would wipe
    // our __proxy_cred sentinel and could also clear Harness's localhost auth cookie.
    if (lower === '"cookies"') continue;
    if (lower === '"*"') {
      kept.push('"cache"', '"storage"', '"executionContexts"');
      continue;
    }
    kept.push(tok);
  }
  return kept.length > 0 ? Array.from(new Set(kept)).join(", ") : null;
}

function rewriteCssRegex(
  css: string,
  baseUrl: string,
  proxyPort: number,
  proxyScheme: "http:" | "https:",
  sessionNonce?: string,
  partitionTag?: string | null,
): string {
  let out = css.replace(/(@import\s+)(['"])([^'"]+)\2/gi, (match, prefix, quote, url) => {
    if (!isAbsoluteOrProtocolRelative(url)) return match;
    return `${prefix}${quote}${toProxyUrl(url, baseUrl, proxyPort, proxyScheme, sessionNonce, partitionTag)}${quote}`;
  });
  out = out.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, quote, url) => {
    const trimmed = String(url).trim();
    if (!isAbsoluteOrProtocolRelative(trimmed)) return match;
    return `url(${quote}${toProxyUrl(trimmed, baseUrl, proxyPort, proxyScheme, sessionNonce, partitionTag)}${quote})`;
  });
  return out;
}

export function rewriteCss(
  css: string,
  baseUrl: string,
  proxyPort: number,
  proxyScheme: "http:" | "https:" = "http:",
  options: {
    readonly isInlineStyle?: boolean;
    readonly sessionNonce?: string;
    readonly partitionTag?: string | null;
  } = {},
): string {
  const { isInlineStyle, sessionNonce, partitionTag } = options;
  if (!css) return css;
  if (!css.includes("http://") && !css.includes("https://") && !css.includes("//")) return css;
  if (isInlineStyle) {
    return rewriteCssRegex(css, baseUrl, proxyPort, proxyScheme, sessionNonce, partitionTag);
  }

  try {
    const res = lightningTransform({
      filename: "style.css",
      code: Buffer.from(css, "utf8"),
      minify: false,
      errorRecovery: true,
      visitor: {
        Url(u) {
          if (u && typeof u.url === "string" && isAbsoluteOrProtocolRelative(u.url)) {
            return {
              ...u,
              url: toProxyUrl(u.url, baseUrl, proxyPort, proxyScheme, sessionNonce, partitionTag),
            };
          }
          return u;
        },
        Rule: {
          import(rule) {
            if (
              rule &&
              rule.value &&
              typeof rule.value.url === "string" &&
              isAbsoluteOrProtocolRelative(rule.value.url)
            ) {
              return {
                ...rule,
                value: {
                  ...rule.value,
                  url: toProxyUrl(
                    rule.value.url,
                    baseUrl,
                    proxyPort,
                    proxyScheme,
                    sessionNonce,
                    partitionTag,
                  ),
                },
              };
            }
            return rule;
          },
        },
      },
    });
    return Buffer.from(res.code).toString("utf8");
  } catch {
    return rewriteCssRegex(css, baseUrl, proxyPort, proxyScheme, sessionNonce, partitionTag);
  }
}

export function rewriteSrcset(
  srcset: string,
  baseUrl: string,
  proxyPort: number,
  proxyScheme: "http:" | "https:" = "http:",
  sessionNonce?: string,
  partitionTag?: string | null,
): string {
  if (!srcset) return srcset;
  return srcset.replace(
    /(^|,\s*)(\s*)(\S+)(\s+\S+)?/g,
    (match, sep, ws, url, descriptor = "") => {
      if (!isAbsoluteOrProtocolRelative(url)) return match;
      return `${sep}${ws}${toProxyUrl(url, baseUrl, proxyPort, proxyScheme, sessionNonce, partitionTag)}${descriptor}`;
    },
  );
}

export function rewriteLinkHeader(
  linkVal: string,
  targetUrl: string,
  proxyPort: number,
  proxyScheme: "http:" | "https:" = "http:",
  sessionNonce?: string,
  partitionTag?: string | null,
): string {
  if (!linkVal) return linkVal;
  return linkVal.replace(/<([^>]+)>/g, (match, rawUrl) => {
    const trimmed = String(rawUrl).trim();
    if (!isAbsoluteOrProtocolRelative(trimmed)) return match;
    return `<${toProxyUrl(trimmed, targetUrl, proxyPort, proxyScheme, sessionNonce, partitionTag)}>`;
  });
}

export function rewriteRefreshHeader(
  refreshVal: string,
  targetUrl: string,
  proxyPort: number,
  proxyScheme: "http:" | "https:" = "http:",
  sessionNonce?: string,
  partitionTag?: string | null,
): string {
  if (!refreshVal) return refreshVal;
  return refreshVal.replace(/(url\s*=\s*['"]?)([^'";\s]+)(['"]?)/i, (m, p1, u, p3) =>
    isAbsoluteOrProtocolRelative(u)
      ? `${p1}${toProxyUrl(u, targetUrl, proxyPort, proxyScheme, sessionNonce, partitionTag)}${p3}`
      : m,
  );
}

function rewriteCspSourceToken(
  token: string,
  options: {
    readonly directive: string;
    readonly targetOrigin: string;
    readonly proxyPort: number;
    readonly proxyScheme: "http:" | "https:";
    readonly sessionNonce?: string;
    readonly partitionTag?: string | null;
    readonly topSitePartitionTag?: string | null;
    readonly hashReplacements?: ReadonlyMap<string, string>;
  },
): string[] {
  const {
    directive,
    targetOrigin,
    proxyPort,
    proxyScheme,
    sessionNonce,
    partitionTag,
    topSitePartitionTag,
    hashReplacements,
  } = options;
  const trimmed = token.trim();
  if (!trimmed) return [];

  // Preserve quoted keywords / nonces / hashes (updating hashes for rewritten inline scripts)
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (hashReplacements && hashReplacements.has(inner)) {
      return [`'${hashReplacements.get(inner)!}'`];
    }
    return [trimmed];
  }

  const lower = trimmed.toLowerCase();
  if (
    lower === "*" ||
    lower === "data:" ||
    lower === "blob:" ||
    lower === "mediastream:" ||
    lower === "filesystem:" ||
    lower === "about:"
  ) {
    return [trimmed];
  }

  const activeParts: Array<string | null> =
    !partitionTag && topSitePartitionTag && EMBED_CSP_DIRECTIVES.has(directive)
      ? [null, topSitePartitionTag]
      : [partitionTag ?? null];

  const emitWildcards = (
    schemeFilters: readonly ("s" | "h")[],
    ws: boolean,
    hostSuffix?: string,
    port?: number,
    pathPart = "",
  ): string[] => {
    const out: string[] = [];
    for (const part of activeParts) {
      for (const sf of schemeFilters) {
        out.push(
          buildProxyWildcardOrigin({
            proxyPort,
            proxyScheme,
            ws,
            sessionNonce,
            partitionTag: part,
            schemeFilter: sf,
            hostSuffix,
            port,
          }) + pathPart,
        );
      }
    }
    return out;
  };

  // Scheme-only sources: preserve upstream scheme semantics via .s. / .h. labels
  if (lower === "https:") return emitWildcards(["s"], false);
  if (lower === "http:") return emitWildcards(["h", "s"], false);
  if (lower === "wss:") return emitWildcards(["s"], true);
  if (lower === "ws:") return emitWildcards(["h", "s"], true);

  const targetIsHttps = targetOrigin.startsWith("https:");

  // Label-preserving wildcard host expressions (e.g. https://*.cdn.com -> *.cdn.com.s.<nonce>.proxy.localhost:<port>)
  if (trimmed.includes("*")) {
    const m = trimmed.match(WILDCARD_HOST_RE);
    if (m) {
      const rawScheme = m[1]?.toLowerCase();
      const hostSuffix = m[2]!.toLowerCase().replace(/\.$/, "");
      const portTok = m[3];
      const pathPart = m[4] && m[4] !== "/" ? m[4] : "";
      const isWs = rawScheme === "ws" || rawScheme === "wss";
      const schemeFilters: readonly ("s" | "h")[] =
        rawScheme === "https" || rawScheme === "wss"
          ? ["s"]
          : rawScheme === "http" || rawScheme === "ws"
            ? ["h"]
            : targetIsHttps
              ? ["s"]
              : ["h", "s"];

      if (VALID_DNS_SUFFIX_RE.test(hostSuffix)) {
        if (portTok === "*") {
          // Wildcard port cannot sit inside a non-leftmost CSP label; keep scheme-locked wildcard
          return emitWildcards(schemeFilters, isWs);
        }
        let explicitPort: number | undefined;
        if (portTok) {
          const pNum = Number(portTok);
          if (Number.isInteger(pNum) && pNum >= 1 && pNum <= 65535) {
            const isDefaultHttps = (rawScheme === "https" || rawScheme === "wss") && pNum === 443;
            const isDefaultHttp = (rawScheme === "http" || rawScheme === "ws") && pNum === 80;
            if (!isDefaultHttps && !isDefaultHttp) explicitPort = pNum;
          }
        }
        return emitWildcards(schemeFilters, isWs, hostSuffix, explicitPort, pathPart);
      }
    }

    const isWs = lower.startsWith("ws://") || lower.startsWith("wss://");
    const schemeFilters: readonly ("s" | "h")[] =
      lower.startsWith("https://") || lower.startsWith("wss://")
        ? ["s"]
        : lower.startsWith("http://") || lower.startsWith("ws://")
          ? ["h"]
          : targetIsHttps
            ? ["s"]
            : ["h", "s"];
    return emitWildcards(schemeFilters, isWs);
  }

  // Explicit URL/origin (with or without scheme)
  try {
    if (lower.startsWith("ws://") || lower.startsWith("wss://")) {
      const httpEquiv = lower.startsWith("wss://")
        ? `https://${trimmed.slice(6)}`
        : `http://${trimmed.slice(5)}`;
      const parsed = new URL(httpEquiv);
      const pathPart = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
      return activeParts.map(
        (part) =>
          `${toProxyOrigin(parsed.origin, proxyPort, true, proxyScheme, sessionNonce, part)}${pathPart}`,
      );
    }

    const hasExplicitScheme = lower.startsWith("http://") || lower.startsWith("https://");
    const candidates = hasExplicitScheme
      ? [trimmed]
      : targetIsHttps
        ? [`https://${trimmed}`]
        : [`http://${trimmed}`, `https://${trimmed}`];

    const out: string[] = [];
    for (const candidate of candidates) {
      const parsed = new URL(candidate);
      if (parsed.hostname.endsWith(PROXY_SUFFIX)) {
        out.push(trimmed);
        continue;
      }
      const pathPart = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
      if (!partitionTag && topSitePartitionTag && EMBED_CSP_DIRECTIVES.has(directive)) {
        const isCrossSite = !isSameSiteOrigin(parsed.origin, targetOrigin);
        out.push(
          `${toProxyOrigin(parsed.origin, proxyPort, false, proxyScheme, sessionNonce, null)}${pathPart}`,
        );
        if (isCrossSite) {
          out.push(
            `${toProxyOrigin(parsed.origin, proxyPort, false, proxyScheme, sessionNonce, topSitePartitionTag)}${pathPart}`,
          );
        }
      } else {
        out.push(
          `${toProxyOrigin(parsed.origin, proxyPort, false, proxyScheme, sessionNonce, partitionTag)}${pathPart}`,
        );
      }
    }
    return out;
  } catch {
    return [trimmed];
  }
}

export function buildProxyBoundaryCsp(options: {
  readonly targetOrigin: string;
  readonly proxyPort: number;
  readonly hostOrigin: string;
  readonly proxyScheme?: "http:" | "https:";
  readonly sessionNonce?: string;
  readonly partitionTag?: string | null;
  readonly topSitePartitionTag?: string | null;
  readonly isWorker?: boolean;
}): string {
  const {
    targetOrigin,
    proxyPort,
    hostOrigin,
    proxyScheme = "http:",
    sessionNonce,
    partitionTag,
    topSitePartitionTag,
    isWorker = false,
  } = options;

  const isHttpsTarget = targetOrigin.startsWith("https:");
  const allHttp = buildProxyWildcardOrigin({
    proxyPort,
    proxyScheme,
    sessionNonce,
    partitionTag,
  });
  const allWs = buildProxyWildcardOrigin({
    proxyPort,
    proxyScheme,
    ws: true,
    sessionNonce,
    partitionTag,
  });
  const activeHttp = isHttpsTarget
    ? buildProxyWildcardOrigin({
        proxyPort,
        proxyScheme,
        sessionNonce,
        partitionTag,
        schemeFilter: "s",
      })
    : allHttp;
  const activeWs = isHttpsTarget
    ? buildProxyWildcardOrigin({
        proxyPort,
        proxyScheme,
        ws: true,
        sessionNonce,
        partitionTag,
        schemeFilter: "s",
      })
    : allWs;

  if (isWorker) {
    return [
      `default-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data: blob: filesystem: mediastream: ${activeHttp} ${activeWs}`,
      `connect-src 'self' data: blob: ${activeHttp} ${activeWs}`,
      `worker-src 'self' blob: ${activeHttp}`,
      `child-src 'self' blob: ${activeHttp}`,
    ].join("; ");
  }

  // Lock nested framing/object directives strictly to prevent cross-site partition escape:
  // - Partitioned frames stay inside their own partition wildcard (activeHttp).
  // - Unpartitioned top-level pages may ONLY frame same-site unpartitioned hosts plus their own
  //   topSitePartitionTag (never global *.<nonce>, blocking both srcdoc bypass and same-site 302 escape).
  let frameSources: string[];
  if (partitionTag) {
    frameSources = [activeHttp];
  } else {
    frameSources = [];
    try {
      const topSiteDomain = getRegistrableSiteDomain(new URL(targetOrigin).hostname);
      if (net.isIP(topSiteDomain) === 0 && VALID_DNS_SUFFIX_RE.test(topSiteDomain)) {
        const sameSiteSchemes: readonly ("s" | "h")[] = isHttpsTarget ? ["s"] : ["h", "s"];
        for (const sf of sameSiteSchemes) {
          const proto = sf === "s" ? "https:" : "http:";
          frameSources.push(
            toProxyOrigin(`${proto}//${topSiteDomain}`, proxyPort, false, proxyScheme, sessionNonce, null),
          );
          frameSources.push(
            buildProxyWildcardOrigin({
              proxyPort,
              proxyScheme,
              sessionNonce,
              hostSuffix: topSiteDomain,
              schemeFilter: sf,
            }),
          );
        }
      }
    } catch {}
    if (topSitePartitionTag) {
      frameSources.push(
        buildProxyWildcardOrigin({
          proxyPort,
          proxyScheme,
          sessionNonce,
          partitionTag: topSitePartitionTag,
          schemeFilter: isHttpsTarget ? "s" : undefined,
        }),
      );
    }
    frameSources = Array.from(new Set(frameSources));
  }
  const frameSrcSuffix = frameSources.length > 0 ? ` ${frameSources.join(" ")}` : "";

  const allSessionProxyWildcard = buildProxyWildcardOrigin({
    proxyPort,
    proxyScheme,
    sessionNonce,
  });

  return [
    `default-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data: blob: filesystem: mediastream: ${activeHttp} ${activeWs}`,
    `img-src 'self' data: blob: filesystem: mediastream: ${allHttp}`,
    `media-src 'self' data: blob: filesystem: mediastream: ${allHttp}`,
    `connect-src 'self' data: blob: ${activeHttp} ${activeWs}`,
    `frame-src 'self' about: data: blob:${frameSrcSuffix}`,
    `worker-src 'self' blob: ${activeHttp}`,
    `child-src 'self' about: data: blob:${frameSrcSuffix}`,
    `object-src 'self' data: blob:${frameSrcSuffix}`,
    `form-action 'self' ${allHttp}`,
    `base-uri 'self' ${activeHttp}`,
    `frame-ancestors ${expandLoopbackHostOrigins(hostOrigin).join(" ")} ${allSessionProxyWildcard}`,
  ].join("; ");
}

function expandLoopbackHostOrigins(hostOrigin: string): string[] {
  try {
    const parsed = new URL(hostOrigin);
    const portSuffix = parsed.port ? `:${parsed.port}` : "";
    if (parsed.hostname === "localhost") {
      return [hostOrigin, `${parsed.protocol}//127.0.0.1${portSuffix}`];
    }
    if (parsed.hostname === "127.0.0.1") {
      return [hostOrigin, `${parsed.protocol}//localhost${portSuffix}`];
    }
  } catch {}
  return [hostOrigin];
}

function buildFrameAncestorsTokens(options: {
  readonly hostOrigin: string;
  readonly targetOrigin: string;
  readonly proxyPort: number;
  readonly proxyScheme: "http:" | "https:";
  readonly sessionNonce?: string;
  readonly partitionTag?: string | null;
  readonly allowSelf: boolean;
}): string[] {
  const tokens = expandLoopbackHostOrigins(options.hostOrigin);
  if (options.allowSelf) {
    tokens.push(
      toProxyOrigin(
        options.targetOrigin,
        options.proxyPort,
        false,
        options.proxyScheme,
        options.sessionNonce,
        options.partitionTag,
      ),
    );
    if (options.partitionTag) {
      tokens.push(
        toProxyOrigin(
          options.targetOrigin,
          options.proxyPort,
          false,
          options.proxyScheme,
          options.sessionNonce,
          null,
        ),
      );
    }
  }
  return Array.from(new Set(tokens));
}

function hasEffectiveUnsafeInline(tokens: readonly string[]): boolean {
  let hasUnsafeInline = false;
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower === "'unsafe-inline'") {
      hasUnsafeInline = true;
    } else if (
      lower === "'strict-dynamic'" ||
      lower.startsWith("'nonce-") ||
      lower.startsWith("'sha256-") ||
      lower.startsWith("'sha384-") ||
      lower.startsWith("'sha512-")
    ) {
      return false;
    }
  }
  return hasUnsafeInline;
}

function allowPreludeInScriptDirective(tokens: string[], preludeNonce: string): void {
  const noneIdx = tokens.findIndex((t) => t.toLowerCase() === "'none'");
  if (noneIdx >= 0) tokens.splice(noneIdx, 1);

  // Adding a nonce causes browsers to ignore 'unsafe-inline', breaking upstream inline scripts
  // and inline event handlers; preserve 'unsafe-inline' and ensure 'self' for the external prelude.
  if (hasEffectiveUnsafeInline(tokens)) {
    if (!tokens.some((t) => t.toLowerCase() === "'self'")) {
      tokens.push("'self'");
    }
    return;
  }

  const nonceTok = `'nonce-${preludeNonce}'`;
  if (!tokens.includes(nonceTok)) tokens.push(nonceTok);
}

export function rewriteCsp(
  cspValue: string,
  options: {
    readonly targetOrigin: string;
    readonly proxyPort: number;
    readonly hostOrigin: string;
    readonly proxyScheme?: "http:" | "https:";
    readonly sessionNonce?: string;
    readonly partitionTag?: string | null;
    readonly topSitePartitionTag?: string | null;
    readonly preludeNonce?: string;
    readonly hashReplacements?: ReadonlyMap<string, string>;
    readonly allowSelfFrameAncestor?: boolean;
  },
): string {
  const {
    targetOrigin,
    proxyPort,
    hostOrigin,
    proxyScheme = "http:",
    sessionNonce,
    partitionTag,
    topSitePartitionTag,
    preludeNonce,
    hashReplacements,
  } = options;
  const rawDirectives = cspValue
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);

  const rewrittenDirectives: Array<{ name: string; tokens: string[] }> = [];
  const hasScriptSrcElemDirective = rawDirectives.some(
    (raw) => raw.split(/\s+/, 1)[0]?.toLowerCase() === "script-src-elem",
  );
  let hasFrameAncestors = false;
  let hasScriptSrc = false;
  let hasScriptSrcElem = false;
  let defaultSrcTokens: string[] | null = null;

  for (const raw of rawDirectives) {
    const parts = raw.split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const name = parts[0]!.toLowerCase();
    const values = parts.slice(1);

    if (name === "upgrade-insecure-requests" || name === "block-all-mixed-content") {
      if (proxyScheme === "http:") continue;
      rewrittenDirectives.push({ name, tokens: [] });
      continue;
    }

    if (name === "report-uri" || name === "report-to") {
      continue;
    }

    if (name === "frame-ancestors") {
      hasFrameAncestors = true;
      const allowsSelf = values.some((v) => v.toLowerCase() === "'self'");
      const tokens = buildFrameAncestorsTokens({
        hostOrigin,
        targetOrigin,
        proxyPort,
        proxyScheme,
        sessionNonce,
        partitionTag,
        allowSelf: allowsSelf || Boolean(options.allowSelfFrameAncestor),
      });
      rewrittenDirectives.push({ name, tokens });
      continue;
    }

    const mapped = Array.from(
      new Set(
        values.flatMap((tok) =>
          rewriteCspSourceToken(tok, {
            directive: name,
            targetOrigin,
            proxyPort,
            proxyScheme,
            sessionNonce,
            partitionTag,
            topSitePartitionTag,
            hashReplacements,
          }),
        ),
      ),
    );

    if (name === "default-src") {
      defaultSrcTokens = mapped;
    } else if (name === "script-src") {
      hasScriptSrc = true;
      if (preludeNonce && !hasScriptSrcElemDirective) {
        allowPreludeInScriptDirective(mapped, preludeNonce);
      }
    } else if (name === "script-src-elem") {
      hasScriptSrcElem = true;
      if (preludeNonce) {
        allowPreludeInScriptDirective(mapped, preludeNonce);
      }
    }

    rewrittenDirectives.push({ name, tokens: mapped });
  }

  if (preludeNonce && !hasScriptSrc && !hasScriptSrcElem && defaultSrcTokens) {
    const inherited = defaultSrcTokens.filter((t) => t.toLowerCase() !== "'none'");
    allowPreludeInScriptDirective(inherited, preludeNonce);
    rewrittenDirectives.push({ name: "script-src", tokens: inherited });
  }

  if (!hasFrameAncestors && options.allowSelfFrameAncestor !== undefined) {
    const tokens = buildFrameAncestorsTokens({
      hostOrigin,
      targetOrigin,
      proxyPort,
      proxyScheme,
      sessionNonce,
      partitionTag,
      allowSelf: options.allowSelfFrameAncestor,
    });
    rewrittenDirectives.push({ name: "frame-ancestors", tokens });
  }

  return rewrittenDirectives
    .map((d) => (d.tokens.length > 0 ? `${d.name} ${d.tokens.join(" ")}` : d.name))
    .join("; ");
}

export function rewriteResponseHeaders(
  upstreamHeaders: Record<string, string | string[] | undefined>,
  options: {
    readonly targetUrl: string;
    readonly proxyPort: number;
    readonly hostOrigin: string;
    readonly proxyScheme?: "http:" | "https:";
    readonly sessionNonce?: string;
    readonly partitionTag?: string | null;
    readonly topSitePartitionTag?: string | null;
    readonly preludeNonce?: string;
    readonly hashReplacements?: ReadonlyMap<string, string>;
    readonly reqOriginHeader?: string;
    readonly stripContentEncoding?: boolean;
    readonly nonHttpOnlyRecords?: readonly ClientCookieSyncRecord[];
    readonly coiMode?: boolean;
    readonly isDocument?: boolean;
    readonly isWorker?: boolean;
    readonly isSameOriginRequest?: boolean;
    readonly plantSentinelCookie?: boolean;
  },
): Record<string, string | string[]> {
  const {
    targetUrl,
    proxyPort,
    hostOrigin,
    proxyScheme = "http:",
    sessionNonce,
    partitionTag,
    topSitePartitionTag,
    preludeNonce,
    hashReplacements,
    stripContentEncoding = false,
    nonHttpOnlyRecords,
    coiMode = false,
    isDocument = false,
    isWorker = false,
    isSameOriginRequest = false,
    plantSentinelCookie = false,
  } = options;
  const out: Record<string, string | string[]> = {};
  const targetOrigin = new URL(targetUrl).origin;

  const rawXfo = upstreamHeaders["x-frame-options"];
  const xfoStr = (Array.isArray(rawXfo) ? rawXfo[0] : rawXfo ?? "").trim().toLowerCase();
  const xfoRestrictsFrame = xfoStr === "deny" || xfoStr === "sameorigin";
  const xfoAllowsSelf = xfoStr === "sameorigin";
  const cspPolicies: string[] = [];

  for (const [rawKey, rawVal] of Object.entries(upstreamHeaders)) {
    if (rawVal === undefined) continue;
    const key = rawKey.toLowerCase();
    if (STRIP_RESPONSE_HEADERS.has(key) || key === "set-cookie") continue;
    if (
      stripContentEncoding &&
      (key === "content-encoding" || key === "content-length" || key === "etag")
    ) {
      continue;
    }
    // Rewritten HTML documents embed one-time frameRegToken / preludeNonce / initialCookies,
    // so browsers must never serve them from HTTP cache.
    if (
      isDocument &&
      !isWorker &&
      stripContentEncoding &&
      (key === "cache-control" ||
        key === "pragma" ||
        key === "expires" ||
        key === "last-modified" ||
        key === "age")
    ) {
      continue;
    }

    if (key === "content-security-policy") {
      const rawList = Array.isArray(rawVal) ? rawVal : [rawVal];
      for (const val of rawList) {
        const rewritten = rewriteCsp(val, {
          targetOrigin,
          proxyPort,
          hostOrigin,
          proxyScheme,
          sessionNonce,
          partitionTag,
          topSitePartitionTag,
          preludeNonce,
          hashReplacements,
          allowSelfFrameAncestor: xfoRestrictsFrame ? xfoAllowsSelf : undefined,
        });
        if (rewritten) cspPolicies.push(rewritten);
      }
      continue;
    }

    if (key === "clear-site-data") {
      if (!targetOrigin.startsWith("https:")) continue;
      const sanitized = sanitizeClearSiteDataHeader(rawVal);
      if (sanitized) out["clear-site-data"] = sanitized;
      continue;
    }

    if (key === "link") {
      if (Array.isArray(rawVal)) {
        out["link"] = rawVal.map((v) =>
          rewriteLinkHeader(v, targetUrl, proxyPort, proxyScheme, sessionNonce, partitionTag),
        );
      } else {
        out["link"] = rewriteLinkHeader(
          rawVal,
          targetUrl,
          proxyPort,
          proxyScheme,
          sessionNonce,
          partitionTag,
        );
      }
      continue;
    }

    if (key === "refresh" && typeof rawVal === "string") {
      out["refresh"] = rewriteRefreshHeader(
        rawVal,
        targetUrl,
        proxyPort,
        proxyScheme,
        sessionNonce,
        partitionTag,
      );
      continue;
    }

    if (key === "location" && typeof rawVal === "string") {
      out["location"] = toProxyUrl(
        rawVal,
        targetUrl,
        proxyPort,
        proxyScheme,
        sessionNonce,
        partitionTag,
      );
      continue;
    }

    if (key === "access-control-allow-origin" && typeof rawVal === "string") {
      const v = rawVal.trim();
      if (v === "*") {
        // Never reflect Origin for ACAO:* + ACAC:true; preserve "*" so browsers enforce the Fetch block
        out["access-control-allow-origin"] = "*";
      } else if (v.startsWith("http://") || v.startsWith("https://")) {
        out["access-control-allow-origin"] = toProxyOrigin(
          v,
          proxyPort,
          false,
          proxyScheme,
          sessionNonce,
          partitionTag,
        );
      } else {
        out["access-control-allow-origin"] = v;
      }
      continue;
    }

    out[key] = rawVal;
  }

  // Convert upstream X-Frame-Options into an equivalent CSP frame-ancestors policy permitting hostOrigin
  if (cspPolicies.length === 0 && xfoRestrictsFrame && isDocument && !isWorker) {
    const tokens = buildFrameAncestorsTokens({
      hostOrigin,
      targetOrigin,
      proxyPort,
      proxyScheme,
      sessionNonce,
      partitionTag,
      allowSelf: xfoAllowsSelf,
    });
    cspPolicies.push(`frame-ancestors ${tokens.join(" ")}`);
  }

  // Always layer a second native boundary CSP on proxied documents and workers to lock egress
  // strictly to proxy origins, block active mixed content on HTTPS, and enforce frame-ancestors.
  if (isDocument || isWorker) {
    cspPolicies.push(
      buildProxyBoundaryCsp({
        targetOrigin,
        proxyPort,
        hostOrigin,
        proxyScheme,
        sessionNonce,
        partitionTag,
        topSitePartitionTag,
        isWorker,
      }),
    );
  }

  if (cspPolicies.length === 1) {
    out["content-security-policy"] = cspPolicies[0]!;
  } else if (cspPolicies.length > 1) {
    out["content-security-policy"] = cspPolicies;
  }

  if (isDocument && !isWorker) {
    out["origin-agent-cluster"] = "?1";
    if (stripContentEncoding) {
      out["cache-control"] = "no-store";
      out["pragma"] = "no-cache";
    }
    // Non-HTTPS upstreams must not inherit Secure Context powerful APIs via *.proxy.localhost
    if (targetOrigin.startsWith("http:")) {
      out["permissions-policy"] = HTTP_RESTRICTIVE_PERMISSIONS_POLICY;
    }
  }
  if (coiMode && isDocument && !isWorker) {
    out["cross-origin-opener-policy"] = "same-origin";
    out["cross-origin-embedder-policy"] = "credentialless";
  }

  // Plant a session-wide HttpOnly sentinel cookie so the proxy can distinguish credentialed vs
  // uncredentialed CORS requests reliably without trusting guest-side prelude code.
  if (plantSentinelCookie) {
    const domainAttr = sessionNonce ? `Domain=.${sessionNonce.toLowerCase()}${PROXY_SUFFIX}; ` : "";
    out["set-cookie"] = `__proxy_cred=1; ${domainAttr}Path=/; HttpOnly; SameSite=None; Secure`;
  }

  // Only emit x-proxy-set-cookie to same-origin requests and never expose it via CORS
  if (isSameOriginRequest && nonHttpOnlyRecords && nonHttpOnlyRecords.length > 0) {
    out["x-proxy-set-cookie"] = Buffer.from(JSON.stringify(nonHttpOnlyRecords), "utf8").toString(
      "base64url",
    );
  }

  return out;
}

export type FetchSite = "same-origin" | "same-site" | "cross-site" | "none";

function computeFetchSite(initiatorOrigin: string | null, targetOrigin: string): FetchSite {
  if (!initiatorOrigin) return "none";
  if (initiatorOrigin === "null") return "cross-site";
  try {
    const a = new URL(initiatorOrigin);
    const b = new URL(targetOrigin);
    if (a.origin === b.origin) return "same-origin";
    if (a.protocol === b.protocol) {
      if (getRegistrableSiteDomain(a.hostname) === getRegistrableSiteDomain(b.hostname)) {
        return "same-site";
      }
    }
    return "cross-site";
  } catch {
    return "cross-site";
  }
}

export function rewriteRequestHeaders(
  reqHeaders: Record<string, string | string[] | undefined>,
  options: {
    readonly targetOrigin: string;
    readonly hostOrigin: string;
    readonly sessionNonce?: string;
    readonly partitionTag?: string | null;
  },
): {
  readonly headers: Record<string, string | string[]>;
  readonly fetchSite: FetchSite;
  readonly initiatorOrigin: string | null;
  readonly isHostInitiatedNav: boolean;
  readonly cookiePartitionTag?: string;
} {
  const { targetOrigin, hostOrigin, sessionNonce, partitionTag } = options;
  const targetHost = new URL(targetOrigin).host;
  const out: Record<string, string | string[]> = {};
  let initiatorOrigin: string | null = null;
  let isHostInitiatedNav = false;
  let initiatorPartitionTag: string | undefined;
  const rawSecFetchSite = String(reqHeaders["sec-fetch-site"] ?? "").toLowerCase();
  const rawSecFetchDest = String(reqHeaders["sec-fetch-dest"] ?? "").toLowerCase();

  for (const [rawKey, rawVal] of Object.entries(reqHeaders)) {
    if (rawVal === undefined) continue;
    const key = rawKey.toLowerCase();
    if (
      key === "host" ||
      key === "cookie" ||
      key === "connection" ||
      key === "keep-alive" ||
      key === "transfer-encoding" ||
      key === "upgrade" ||
      key === "proxy-connection" ||
      key === "te" ||
      key === "sec-fetch-site" ||
      key === "sec-fetch-dest"
    ) {
      continue;
    }

    if (key === "origin" && typeof rawVal === "string") {
      if (rawVal.trim().toLowerCase() === "null") {
        out["origin"] = "null";
        initiatorOrigin = "null";
        continue;
      }
      try {
        const parsed = new URL(rawVal);
        const decoded = decodeProxyHostInfo(parsed.hostname, sessionNonce);
        initiatorPartitionTag = decoded ? decoded.partitionTag ?? computePartitionTag(decoded.origin) : undefined;
        if (decoded) {
          out["origin"] = decoded.origin;
          initiatorOrigin = decoded.origin;
        } else if (rawVal === hostOrigin) {
          // Exact hostOrigin match ONLY (never trust arbitrary localhost/127.0.0.1 ports)
          out["origin"] = targetOrigin;
          initiatorOrigin = targetOrigin;
          isHostInitiatedNav = true;
        } else {
          out["origin"] = rawVal;
          initiatorOrigin = parsed.origin;
        }
      } catch {
        out["origin"] = rawVal;
        initiatorOrigin = "null";
      }
      continue;
    }

    if (key === "referer" && typeof rawVal === "string") {
      try {
        const parsed = new URL(rawVal);
        const decoded = decodeProxyHostInfo(parsed.hostname, sessionNonce);
        if (decoded) {
          out["referer"] = `${decoded.origin}${parsed.pathname}${parsed.search}`;
          if (!initiatorOrigin) {
            initiatorOrigin = decoded.origin;
            initiatorPartitionTag = decoded.partitionTag ?? computePartitionTag(decoded.origin);
          }
        } else if (parsed.origin === hostOrigin) {
          isHostInitiatedNav = true;
        } else {
          out["referer"] = rawVal;
          if (!initiatorOrigin) initiatorOrigin = parsed.origin;
        }
      } catch {}
      continue;
    }

    out[key] = rawVal;
  }

  let fetchSite: FetchSite;
  if (initiatorOrigin !== null) {
    fetchSite = computeFetchSite(initiatorOrigin, targetOrigin);
  } else if (rawSecFetchSite === "same-origin") {
    // Browser-attested same-origin (distinct subdomain per origin cannot be forged cross-origin)
    fetchSite = "same-origin";
    initiatorOrigin = targetOrigin;
    initiatorPartitionTag = partitionTag ?? computePartitionTag(targetOrigin);
  } else if (isHostInitiatedNav || rawSecFetchSite === "none") {
    fetchSite = "none";
  } else if (!rawSecFetchSite && !rawSecFetchDest) {
    // Direct non-browser HTTP client (no Fetch Metadata headers)
    fetchSite = "none";
  } else {
    // Missing Origin/Referer on cross-origin/same-site browser request (e.g. no-referrer): fail closed
    fetchSite = "cross-site";
  }

  // Partitioned hosts always represent embedded third-party cross-site contexts (even under no-referrer/Origin:null)
  if (partitionTag) {
    isHostInitiatedNav = false;
    if (fetchSite === "none") {
      fetchSite = "cross-site";
    }
  }

  const isTopLevelTabNav = rawSecFetchDest === "iframe" && !partitionTag;

  if (rawSecFetchDest) {
    out["sec-fetch-dest"] =
      rawSecFetchDest === "iframe" && isHostInitiatedNav ? "document" : rawSecFetchDest;
  }

  out["sec-fetch-site"] = fetchSite;
  out["host"] = targetHost;
  // A subresource URL is chosen by the page. Only the initiator can identify its top site.
  const cookiePartitionTag = isHostInitiatedNav || isTopLevelTabNav
    ? computePartitionTag(targetOrigin)
    : initiatorOrigin === "null" ? undefined : initiatorPartitionTag;
  return { headers: out, fetchSite, initiatorOrigin, isHostInitiatedNav, cookiePartitionTag };
}

function recordHashReplacements(
  hashReplacements: Map<string, string> | undefined,
  orig: string,
  next: string,
): void {
  if (!hashReplacements || next === orig) return;
  for (const alg of ["sha256", "sha384", "sha512"] as const) {
    const origHash = crypto.createHash(alg).update(orig, "utf8").digest("base64");
    const nextHash = crypto.createHash(alg).update(next, "utf8").digest("base64");
    hashReplacements.set(`${alg}-${origHash}`, `${alg}-${nextHash}`);
  }
}

function rewriteImportMapJson(
  jsonStr: string,
  baseUrl: string,
  proxyPort: number,
  proxyScheme: "http:" | "https:",
  sessionNonce?: string,
  partitionTag?: string | null,
): string {
  try {
    const map = JSON.parse(jsonStr) as {
      imports?: Record<string, string>;
      scopes?: Record<string, Record<string, string>>;
    };
    if (!map || typeof map !== "object") return jsonStr;
    let changed = false;
    const rwVal = (v: string) => {
      if (typeof v === "string" && isAbsoluteOrProtocolRelative(v)) {
        const next = toProxyUrl(v, baseUrl, proxyPort, proxyScheme, sessionNonce, partitionTag);
        if (next !== v) changed = true;
        return next;
      }
      return v;
    };
    if (map.imports && typeof map.imports === "object") {
      for (const k of Object.keys(map.imports)) {
        map.imports[k] = rwVal(map.imports[k]!);
      }
    }
    if (map.scopes && typeof map.scopes === "object") {
      const nextScopes: Record<string, Record<string, string>> = {};
      for (const [scopeKey, scopeMap] of Object.entries(map.scopes)) {
        const rwScopeKey = rwVal(scopeKey);
        if (scopeMap && typeof scopeMap === "object") {
          const nextInner: Record<string, string> = {};
          for (const [k, v] of Object.entries(scopeMap)) {
            nextInner[k] = rwVal(v);
          }
          nextScopes[rwScopeKey] = nextInner;
        }
      }
      map.scopes = nextScopes;
    }
    return changed ? JSON.stringify(map) : jsonStr;
  } catch {
    return jsonStr;
  }
}

export interface RewriteHtmlOptions {
  readonly targetUrl: string;
  readonly targetOrigin: string;
  readonly proxyPort: number;
  readonly hostOrigin: string;
  readonly preludeScriptUrl: string;
  readonly proxyScheme?: "http:" | "https:";
  readonly sessionNonce?: string;
  readonly partitionTag?: string | null;
  readonly topSitePartitionTag?: string | null;
  readonly frameRegToken?: string;
  readonly preludeNonce?: string;
  readonly hashReplacements?: Map<string, string>;
  readonly initialCookies?: readonly ClientCookieSyncRecord[];
  readonly spoofedNavigator?: SpoofedNavigatorProfile | null;
  readonly jsCache: JsRewriteCache;
  readonly rewriteSpecifier?: (specifier: string) => string;
}

export function rewriteHtml(htmlString: string, options: RewriteHtmlOptions): Promise<string> {
  const {
    targetUrl,
    targetOrigin,
    proxyPort,
    hostOrigin,
    preludeScriptUrl,
    proxyScheme = "http:",
    sessionNonce,
    partitionTag = null,
    topSitePartitionTag = null,
    frameRegToken,
    preludeNonce,
    hashReplacements,
    initialCookies = [],
    spoofedNavigator = null,
    jsCache,
    rewriteSpecifier,
  } = options;

  const targetParsed = new URL(targetOrigin);
  const topSiteDomain = getRegistrableSiteDomain(targetParsed.hostname);
  const topSiteProtocol = targetParsed.protocol;

  // Escape all < and > so URLs like ?a=<!--<script> cannot desync HTML5 script parsing
  const cfg = JSON.stringify({
    targetOrigin,
    targetUrl,
    proxyPort,
    hostOrigin,
    proxyScheme,
    sessionNonce: sessionNonce ?? "",
    partitionTag: partitionTag ?? "",
    topSitePartitionTag: topSitePartitionTag ?? "",
    topSiteDomain,
    topSiteProtocol,
    frameRegToken: frameRegToken ?? "",
    initialCookies,
    spoofedNavigator,
  })
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e");
  const nonceAttr = preludeNonce ? ` nonce="${preludeNonce}"` : "";
  const prelude = `<script data-proxy-prelude="1"${nonceAttr}>window.__HARNESS_PROXY_CONFIG__=${cfg};</script><script data-proxy-prelude="1"${nonceAttr} src="${preludeScriptUrl}"></script>`;

  const metaPlaceholderPrefix = `__HARNESS_META_CSP_${crypto.randomBytes(8).toString("hex")}_`;
  const pendingMetaCsps: Array<{ readonly placeholder: string; readonly rawContent: string }> = [];

  return new Promise((resolve, reject) => {
    const rewriter = new RewritingStream();
    let injected = false;
    let inStyle = false;
    let styleBuf = "";
    let inInlineScript = false;
    let inImportMap = false;
    let inlineScriptIsModule = false;
    let scriptBuf = "";
    let effectiveBaseUrl = targetUrl;
    const chunks: string[] = [];

    rewriter.on("data", (chunk: string) => chunks.push(chunk));
    rewriter.on("error", reject);
    rewriter.on("end", () => {
      let result = chunks.join("");
      if (!injected) result = prelude + result;
      // Second pass: rewrite <meta http-equiv="Content-Security-Policy"> AFTER all inline scripts
      // have been rewritten and populated hashReplacements.
      for (const entry of pendingMetaCsps) {
        const rewrittenCsp = rewriteCsp(entry.rawContent, {
          targetOrigin,
          proxyPort,
          hostOrigin,
          proxyScheme,
          sessionNonce,
          partitionTag,
          topSitePartitionTag,
          preludeNonce,
          hashReplacements,
        });
        result = result.replace(entry.placeholder, () => escapeHtmlAttr(rewrittenCsp));
      }
      resolve(result);
    });

    rewriter.on("startTag", (startTag) => {
      const tagName = startTag.tagName.toLowerCase();

      if (tagName === "base") {
        const hrefAttr = startTag.attrs.find((a) => a.name.toLowerCase() === "href");
        if (hrefAttr && hrefAttr.value) {
          try {
            effectiveBaseUrl = new URL(hrefAttr.value, targetUrl).href;
          } catch {}
        }
      }

      if (tagName === "meta") {
        const httpEquivAttr = startTag.attrs.find((a) => a.name.toLowerCase() === "http-equiv");
        if (httpEquivAttr) {
          const val = httpEquivAttr.value.trim().toLowerCase();
          if (val === "x-frame-options" || val === "content-security-policy-report-only") {
            return;
          }
          if (val === "content-security-policy") {
            const contentAttr = startTag.attrs.find((a) => a.name.toLowerCase() === "content");
            if (contentAttr) {
              const placeholder = `${metaPlaceholderPrefix}${pendingMetaCsps.length}__`;
              pendingMetaCsps.push({ placeholder, rawContent: contentAttr.value });
              contentAttr.value = placeholder;
            }
          }
          if (val === "refresh") {
            const contentAttr = startTag.attrs.find((a) => a.name.toLowerCase() === "content");
            if (contentAttr) {
              contentAttr.value = rewriteRefreshHeader(
                contentAttr.value,
                effectiveBaseUrl,
                proxyPort,
                proxyScheme,
                sessionNonce,
                partitionTag,
              );
            }
          }
        }
      }

      if ((tagName === "script" || tagName === "link") &&
          startTag.attrs.some((a) => a.name.toLowerCase() === "integrity" && a.value.trim())) {
        const urlName = tagName === "script" ? "src" : "href";
        const url = startTag.attrs.find((a) => a.name.toLowerCase() === urlName);
        if (url) url.value = withIntegrityHint(url.value);
      }

      const newAttrs = [];
      for (const attr of startTag.attrs) {
        const name = attr.name.toLowerCase();
        if (URL_ATTRS.has(name)) {
          if (isAbsoluteOrProtocolRelative(attr.value)) {
            let attrPartition = partitionTag;
            if (
              !attrPartition &&
              topSitePartitionTag &&
              EMBED_FRAME_TAGS.has(tagName) &&
              (name === "src" || name === "data")
            ) {
              try {
                const resolved = new URL(attr.value.trim(), effectiveBaseUrl);
                if (!isSameSiteOrigin(resolved.origin, targetOrigin)) {
                  attrPartition = topSitePartitionTag;
                }
              } catch {}
            }
            newAttrs.push({
              ...attr,
              value: toProxyUrl(
                attr.value,
                effectiveBaseUrl,
                proxyPort,
                proxyScheme,
                sessionNonce,
                attrPartition,
              ),
            });
            continue;
          }
        } else if (SRCSET_ATTRS.has(name)) {
          newAttrs.push({
            ...attr,
            value: rewriteSrcset(
              attr.value,
              effectiveBaseUrl,
              proxyPort,
              proxyScheme,
              sessionNonce,
              partitionTag,
            ),
          });
          continue;
        } else if (name === "style") {
          const rewrittenStyle = rewriteCss(attr.value, effectiveBaseUrl, proxyPort, proxyScheme, {
            isInlineStyle: true,
            sessionNonce,
            partitionTag,
          });
          recordHashReplacements(hashReplacements, attr.value, rewrittenStyle);
          newAttrs.push({
            ...attr,
            value: rewrittenStyle,
          });
          continue;
        } else if (name === "target" && TARGET_TAGS.has(tagName)) {
          const v = attr.value.trim().toLowerCase();
          if (v === "_top" || v === "_parent") {
            newAttrs.push({ ...attr, value: "_self" });
            continue;
          }
        } else if (tagName === "template" && name === "shadowrootmode") {
          if (attr.value.trim().toLowerCase() === "closed") {
            newAttrs.push({ ...attr, value: "open" });
            continue;
          }
        }
        newAttrs.push(attr);
      }

      startTag.attrs = newAttrs;

      if (tagName === "head") {
        rewriter.emitStartTag(startTag);
        if (!injected) {
          rewriter.emitRaw(prelude);
          injected = true;
        }
        return;
      }

      if (
        !injected &&
        (tagName === "body" || tagName === "script" || tagName === "link" || tagName === "style")
      ) {
        rewriter.emitRaw(prelude);
        injected = true;
      }

      if (tagName === "style" && !startTag.selfClosing) {
        inStyle = true;
        styleBuf = "";
      }

      if (tagName === "script" && !startTag.selfClosing) {
        const hasSrc = startTag.attrs.some((a) => a.name.toLowerCase() === "src");
        const typeAttr = startTag.attrs.find((a) => a.name.toLowerCase() === "type");
        const typeVal = typeAttr ? typeAttr.value.trim().toLowerCase().split(";")[0]!.trim() : "";
        if (!hasSrc && typeVal === "importmap") {
          inImportMap = true;
          scriptBuf = "";
        } else if (!hasSrc && JS_SCRIPT_TYPES.has(typeVal)) {
          inInlineScript = true;
          inlineScriptIsModule = typeVal === "module";
          scriptBuf = "";
        }
      }

      rewriter.emitStartTag(startTag);
    });

    rewriter.on("text", (textToken) => {
      if (inStyle) {
        styleBuf += textToken.text;
        return;
      }
      if (inInlineScript || inImportMap) {
        scriptBuf += textToken.text;
        return;
      }
      rewriter.emitText(textToken);
    });

    rewriter.on("endTag", (endTag) => {
      const tagName = endTag.tagName.toLowerCase();
      if (inStyle && tagName === "style") {
        inStyle = false;
        const rewrittenStyle = rewriteCss(styleBuf, effectiveBaseUrl, proxyPort, proxyScheme, {
          sessionNonce,
          partitionTag,
        });
        recordHashReplacements(hashReplacements, styleBuf, rewrittenStyle);
        rewriter.emitRaw(rewrittenStyle);
        styleBuf = "";
      } else if (inImportMap && tagName === "script") {
        inImportMap = false;
        const rewrittenImportMap = rewriteImportMapJson(
          scriptBuf,
          effectiveBaseUrl,
          proxyPort,
          proxyScheme,
          sessionNonce,
          partitionTag,
        );
        recordHashReplacements(hashReplacements, scriptBuf, rewrittenImportMap);
        rewriter.emitRaw(rewrittenImportMap);
        scriptBuf = "";
      } else if (inInlineScript && tagName === "script") {
        inInlineScript = false;
        const rewrittenScript = jsCache.rewrite(scriptBuf, {
          isModule: inlineScriptIsModule,
          rewriteSpecifier,
        });
        recordHashReplacements(hashReplacements, scriptBuf, rewrittenScript);
        rewriter.emitRaw(rewrittenScript);
        scriptBuf = "";
      }
      rewriter.emitEndTag(endTag);
    });

    rewriter.end(htmlString);
  });
}
