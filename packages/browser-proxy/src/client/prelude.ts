// Pure browser virtualization + postMessage execution primitives for @harness/browser-proxy.
// Contains ZERO AX Tree or autofill logic — downstream modules (e.g. @harness/browser-ax,
// @harness/browser-auth) inject dynamically via ensureClientModule() and read
// window.__harnessProxyRuntime.

import {
  installRuntime,
  markSyntheticEvent,
  rewriteJs,
  scrubRewrittenSource,
} from "@harness/browser-ast/browser";
import {
  PROXY_SUFFIX,
  withIntegrityHint,
  withoutIntegrityHint,
  decodeProxyHost,
  decodeProxyHostInfo,
  encodeOrigin,
} from "../origin-codec.ts";

interface ProxyPreludeConfig {
  readonly targetOrigin?: string;
  readonly targetUrl?: string;
  readonly proxyPort?: number;
  readonly hostOrigin?: string;
  readonly proxyScheme?: "http:" | "https:";
  readonly sessionNonce?: string;
  readonly partitionTag?: string;
  readonly topSitePartitionTag?: string;
  readonly topSiteDomain?: string;
  readonly topSiteProtocol?: string;
  readonly frameRegToken?: string;
  readonly initialCookies?: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly domain?: string;
    readonly path?: string;
    readonly expiresAt?: number | null;
  }>;
  readonly spoofedNavigator?: {
    readonly userAgent: string;
    readonly appVersion: string;
    readonly brands: ReadonlyArray<{ readonly brand: string; readonly version: string }>;
    readonly fullVersionList?: ReadonlyArray<{ readonly brand: string; readonly version: string }>;
    readonly uaFullVersion?: string;
    readonly mobile: boolean;
    readonly platform: string;
  } | null;
}

export interface HarnessProxyRuntime {
  readonly closedShadowRoots: WeakMap<Element, ShadowRoot>;
  readonly markSyntheticEvent: typeof markSyntheticEvent;
  readonly fromProxyUrl: (url: string) => string;
  readonly toProxyUrl: (url: string, baseRealUrl?: string) => string;
  readonly registerModule: (id: string, api: unknown) => void;
  readonly runAsAgentAction: <T>(fn: () => T) => T;
}

declare global {
  interface Window {
    __HARNESS_PROXY_PRELUDE_INSTALLED__?: boolean;
    __HARNESS_PROXY_WIN_PATCHED__?: boolean;
    __HARNESS_PROXY_CONFIG__?: ProxyPreludeConfig;
    __HARNESS_DIALOG_POLICY__?: { readonly confirm?: boolean; readonly prompt?: string | null };
    __HARNESS_CONSOLE_LOGS__?: Array<{
      readonly level: string;
      readonly text: string;
      readonly timestamp: number;
    }>;
  }
}

(function initHarnessProxyPrelude() {
  if (window.__HARNESS_PROXY_PRELUDE_INSTALLED__) return;
  Object.defineProperty(window, "__HARNESS_PROXY_PRELUDE_INSTALLED__", {
    value: true,
    enumerable: false,
    configurable: false,
  });

  const cfg: ProxyPreludeConfig = window.__HARNESS_PROXY_CONFIG__ ?? {};
  try { delete window.__HARNESS_PROXY_CONFIG__; } catch {}
  const preludeNonce =
    (document.currentScript as HTMLScriptElement | null)?.nonce ||
    (document.querySelector('script[data-proxy-prelude="1"]') as HTMLScriptElement | null)?.nonce ||
    "";
  // Remove prelude script elements from DOM so guest scripts cannot inspect config or nonce.
  try {
    const preludeScripts = document.querySelectorAll('script[data-proxy-prelude="1"]');
    for (let i = 0; i < preludeScripts.length; i++) {
      preludeScripts[i]?.remove();
    }
  } catch {}
  const proxyScheme: "http:" | "https:" =
    cfg.proxyScheme ?? (window.location.protocol === "https:" ? "https:" : "http:");
  const wsScheme = proxyScheme === "https:" ? "wss:" : "ws:";
  const proxyPort =
    cfg.proxyPort ?? (Number(window.location.port) || (proxyScheme === "https:" ? 443 : 80));
  const hostOrigin = cfg.hostOrigin ?? `${proxyScheme}//host.proxy.localhost:${proxyPort}`;
  const sessionNonce = typeof cfg.sessionNonce === "string" ? cfg.sessionNonce.toLowerCase() : "";
  const frameRegToken = typeof cfg.frameRegToken === "string" ? cfg.frameRegToken : "";
  const NONCE_SUFFIX = sessionNonce ? `.${sessionNonce}${PROXY_SUFFIX}` : PROXY_SUFFIX;

  const realParent = window.parent;
  const realTop = window.top;
  const realOpener = window.opener as Window | null;
  const isTopProxiedFrame = realParent === realTop && realParent !== window;

  const hostDecoded = decodeProxyHostInfo(window.location.hostname);
  const activePartitionTag = (cfg.partitionTag || hostDecoded?.partitionTag || "").toLowerCase();
  const topSitePartitionTag = (cfg.topSitePartitionTag || "").toLowerCase();
  const topSiteDomain = (cfg.topSiteDomain || "").toLowerCase();
  const topSiteProtocol = (cfg.topSiteProtocol || "").toLowerCase();

  const targetOrigin =
    cfg.targetOrigin ?? hostDecoded?.origin ?? window.location.origin;

  function isCrossSiteToTop(targetUrl: URL): boolean {
    if (!topSiteDomain) return false;
    const proto = topSiteProtocol || (() => { try { return new URL(targetOrigin).protocol; } catch { return ""; } })();
    if (proto && targetUrl.protocol !== proto) return true;
    const h = targetUrl.hostname.toLowerCase();
    return h !== topSiteDomain && !h.endsWith(`.${topSiteDomain}`);
  }

  function resolveEmbedPartitionTag(targetUrl: URL): string | undefined {
    if (activePartitionTag) return activePartitionTag;
    if (topSitePartitionTag && isCrossSiteToTop(targetUrl)) return topSitePartitionTag;
    return undefined;
  }

  const virtualBlobToReal = new Map<string, string>();
  const realBlobToVirtual = new Map<string, string>();

  function isExternalHttpUrl(urlStr: string): boolean {
    const t = urlStr.trim();
    return t.startsWith("http://") || t.startsWith("https://") || t.startsWith("//");
  }

  function fromProxyUrl(rawUrl: string): string {
    if (!rawUrl) return rawUrl;
    const vb = realBlobToVirtual.get(rawUrl);
    if (vb) return vb;
    try {
      const parsed = new URL(rawUrl);
      const origOrigin = decodeProxyHost(parsed.hostname);
      if (!origOrigin) return rawUrl;
      return `${origOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return rawUrl;
    }
  }

  function toProxyUrl(
    rawUrl: string,
    baseRealUrl?: string,
    overridePartitionTag?: string | null,
  ): string {
    if (!rawUrl) return rawUrl;
    const trimmed = rawUrl.trim();
    const rb = virtualBlobToReal.get(trimmed);
    if (rb) return rb;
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
      parsed = new URL(trimmed, baseRealUrl ?? fromProxyUrl(window.location.href));
    } catch {
      return rawUrl;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return rawUrl;
    if (parsed.hostname.endsWith(PROXY_SUFFIX)) {
      return rawUrl;
    }
    const part =
      overridePartitionTag !== undefined
        ? (overridePartitionTag ?? undefined)
        : (activePartitionTag || undefined);
    return `${proxyScheme}//${encodeOrigin(parsed.origin, part)}${NONCE_SUFFIX}:${proxyPort}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }

  function toProxyEmbedUrl(rawUrl: string, baseRealUrl?: string): string {
    if (!rawUrl) return rawUrl;
    const trimmed = rawUrl.trim();
    const rb = virtualBlobToReal.get(trimmed);
    if (rb) return rb;
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("blob:") ||
      trimmed.startsWith("javascript:") ||
      trimmed.startsWith("about:")
    ) {
      return rawUrl;
    }
    try {
      const parsed = new URL(trimmed, baseRealUrl ?? fromProxyUrl(window.location.href));
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return rawUrl;
      if (parsed.hostname.endsWith(PROXY_SUFFIX)) return rawUrl;
      const part = resolveEmbedPartitionTag(parsed);
      return `${proxyScheme}//${encodeOrigin(parsed.origin, part)}${NONCE_SUFFIX}:${proxyPort}${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return rawUrl;
    }
  }

  function resolveUrlForBrowser(rawUrl: string, baseRealUrl?: string): string {
    const trimmed = rawUrl.trim();
    const rb = virtualBlobToReal.get(trimmed);
    if (rb) return rb;
    if (isExternalHttpUrl(trimmed)) return toProxyUrl(trimmed, baseRealUrl);
    return rawUrl;
  }

  function resolveEmbedUrlForBrowser(rawUrl: string, baseRealUrl?: string): string {
    const trimmed = rawUrl.trim();
    const rb = virtualBlobToReal.get(trimmed);
    if (rb) return rb;
    if (isExternalHttpUrl(trimmed)) return toProxyEmbedUrl(trimmed, baseRealUrl);
    return rawUrl;
  }

  function decodeUrlForGuest(rawUrl: string): string {
    const vb = realBlobToVirtual.get(rawUrl);
    if (vb) return vb;
    if (rawUrl.includes(PROXY_SUFFIX)) return fromProxyUrl(rawUrl);
    return rawUrl;
  }

  function toProxyWsUrl(rawUrl: string): string {
    try {
      const base = fromProxyUrl(window.location.href).replace(/^http/, "ws");
      const parsed = new URL(rawUrl, base);
      if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return rawUrl;
      if (parsed.hostname.endsWith(PROXY_SUFFIX)) {
        return rawUrl;
      }
      const httpOrigin = `${parsed.protocol === "wss:" ? "https:" : "http:"}//${parsed.host}`;
      return `${wsScheme}//${encodeOrigin(httpOrigin, activePartitionTag || undefined)}${NONCE_SUFFIX}:${proxyPort}${parsed.pathname}${parsed.search}`;
    } catch {
      return rawUrl;
    }
  }

  function toProxyOriginStr(rawOrigin: string, mode: "default" | "child" | "parent" = "default"): string {
    const t = rawOrigin.trim();
    if (!t || t === "*" || t === "/" || t === hostOrigin) return rawOrigin;
    if (!t.startsWith("http://") && !t.startsWith("https://")) return rawOrigin;
    try {
      const parsed = new URL(t);
      if (parsed.hostname.endsWith(PROXY_SUFFIX)) {
        return rawOrigin;
      }
      let part: string | undefined = activePartitionTag || undefined;
      if (mode === "child" && !activePartitionTag && topSitePartitionTag && isCrossSiteToTop(parsed)) {
        part = topSitePartitionTag;
      } else if (mode === "parent" && activePartitionTag && !isCrossSiteToTop(parsed)) {
        part = undefined;
      }
      return `${proxyScheme}//${encodeOrigin(parsed.origin, part)}${NONCE_SUFFIX}:${proxyPort}`;
    } catch {
      return rawOrigin;
    }
  }

  function rewriteSrcset(srcset: string): string {
    return srcset.replace(/(^|,\s*)(\s*)(\S+)(\s+\S+)?/g, (m, sep, ws, url, desc = "") =>
      isExternalHttpUrl(url) ? `${sep}${ws}${toProxyUrl(url)}${desc}` : m,
    );
  }

  function rewriteCssUrls(css: string): string {
    if (!css.includes("url(")) return css;
    return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (m, q, url) => {
      const trimmed = String(url).trim();
      return isExternalHttpUrl(trimmed) ? `url(${q}${toProxyUrl(trimmed)}${q})` : m;
    });
  }

  function rewriteHtmlFragment(html: string): string {
    if (
      !html.includes("http://") &&
      !html.includes("https://") &&
      !html.includes("//")
    ) {
      return html;
    }
    let out = html.replace(
      /(\s(?:src|href|action|poster|data|formaction)\s*=\s*)(["'])((?:https?:)?\/\/[^"']+)\2/gi,
      (_m, prefix, q, url) => `${prefix}${q}${toProxyUrl(url)}${q}`,
    );
    out = out.replace(
      /(\ssrcset\s*=\s*)(["'])([^"']+)\2/gi,
      (_m, prefix, q, val) => `${prefix}${q}${rewriteSrcset(val)}${q}`,
    );
    return out;
  }

  function decodeBase64UrlJson(b64u: string): unknown {
    const pad = b64u.length % 4 === 0 ? "" : "=".repeat(4 - (b64u.length % 4));
    const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + pad;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function cookieDomainMatches(reqHost: string, cookieDomain?: string): boolean {
    if (!cookieDomain) return true;
    const h = reqHost.toLowerCase();
    const d = cookieDomain.toLowerCase().replace(/^\.+/, "");
    return h === d || h.endsWith("." + d);
  }

  function cookiePathMatches(reqPath: string, cookiePath?: string): boolean {
    if (!cookiePath || cookiePath === "/") return true;
    if (reqPath === cookiePath) return true;
    if (reqPath.startsWith(cookiePath)) {
      return cookiePath.endsWith("/") || reqPath[cookiePath.length] === "/";
    }
    return false;
  }

  function rewriteCodeInBrowser(code: string, isModule?: boolean): string {
    if (!code || !code.trim()) return code;
    try {
      return rewriteJs(code, {
        mode: "inline-ic",
        isModule,
        rewriteSpecifier: (spec) => (isExternalHttpUrl(spec) ? toProxyUrl(spec) : spec),
      }).code;
    } catch {
      return code;
    }
  }

  function buildInlineWorkerPrelude(originStr: string): string {
    const wCfg = JSON.stringify({
      targetOrigin: originStr,
      targetUrl: originStr + "/",
      proxyPort,
      hostOrigin,
      proxyScheme,
      sessionNonce,
      partitionTag: activePartitionTag,
    });
    return `(function(c){if(self.__HARNESS_WORKER_PATCHED__)return;Object.defineProperty(self,'__HARNESS_WORKER_PATCHED__',{value:true});const S='.proxy.localhost',PS=/^t-[0-9a-f]{16}$/.test(c.partitionTag||'')?'.'+c.partitionTag:'',NS=c.sessionNonce?'.'+c.sessionNonce+S:S,A='abcdefghijklmnopqrstuvwxyz234567',DR=/^[a-z0-9-]+(\\.[a-z0-9-]+)*$/,PR=/^pt-([1-9][0-9]{0,4})$/,NR=/^s-[0-9a-f]{32}$/,TR=/^t-[0-9a-f]{16}$/;const b32=s=>{const b=new TextEncoder().encode(s);let bt=0,v=0,o='';for(let i=0;i<b.length;i++){v=(v<<8)|b[i];bt+=8;while(bt>=5){o+=A[(v>>>(bt-5))&31];bt-=5;}}if(bt>0)o+=A[(v<<(5-bt))&31];return o.length<=60?o:o.match(/.{1,60}/g).join('.');};const enc=s=>{const u=new URL(s),sc=u.protocol==='https:'?'s':'h',pt=u.port?'.pt-'+u.port:'',h=u.hostname.toLowerCase(),ls=h.split('.'),last=ls[ls.length-1]||'';if(h&&h!=='host'&&!h.endsWith(S)&&DR.test(h)&&ls.every(l=>l&&l.length<=63)&&last!=='b32'&&!PR.test(last)&&!TR.test(last)&&!NR.test(last)&&h.length+pt.length+2+PS.length+35+S.length<=253)return h+pt+'.'+sc+PS;return b32(u.origin.toLowerCase())+'.b32.'+sc+PS;};const isE=u=>typeof u==='string'&&(u.startsWith('http://')||u.startsWith('https://')||u.startsWith('//'));const toP=u=>{try{const p=new URL(u,c.targetUrl);if(p.hostname.endsWith(S))return u;return c.proxyScheme+'//'+enc(p.origin)+NS+':'+c.proxyPort+p.pathname+p.search+p.hash;}catch{return u;}};const vLoc=new URL(c.targetUrl);const __W=self,__D=Object.create(null);const tk=p=>typeof p==='string'||typeof p==='number'||typeof p==='symbol'?p:String(p);const $gw=(o,p)=>{const k=tk(p);return k==='location'?vLoc:(k==='top'&&o===__W?__W:o[k]);};const $sw=(o,p,v)=>{const k=tk(p);if(k==='location'||(k==='top'&&o===__W))return v;o[k]=v;return v;};Object.defineProperty(self,'__W',{value:__W,writable:false,configurable:false});Object.defineProperty(self,'__D',{value:__D,writable:false,configurable:false});Object.defineProperty(self,'$se',{value:null,writable:false,configurable:false});Object.assign(self,{$gw,$sw,$swOp:(o,p,op,v)=>$sw(o,tk(p),v),$dw:(o,p)=>{const k=tk(p);return k==='location'?false:delete o[k];},$upd:(o,p,op,pre)=>{const k=tk(p),n=Number($gw(o,k))+(op==='++'?1:-1);$sw(o,k,n);return pre?n:n-(op==='++'?1:-1);},$wd:o=>o,$get:(o,p)=>{const k=tk(p);return o===__W||o===__D?$gw(o,k):o[k];},$set:(o,p,v)=>{const k=tk(p);return o===__W||o===__D?$sw(o,k,v):(o[k]=v);},$setOp:(o,p,op,v)=>{const k=tk(p);return o===__W||o===__D?$sw(o,k,v):(o[k]=v);},$del:(o,p)=>delete o[tk(p)],$call:(o,p,...a)=>{const k=tk(p);return (o===__W||o===__D?$gw(o,k):o[k]).apply(o,a);},$callOpt:(o,p,...a)=>{if(o==null)return undefined;const k=tk(p);return (o===__W||o===__D?$gw(o,k):o[k])?.apply(o,a);},$it:o=>o?o.isTrusted:false,__rw:s=>s,__rwArgs:a=>a,__rwImport:s=>isE(s)?toP(s):s,__rwImportMetaUrl:u=>u});if(typeof self.fetch==='function'){const of=self.fetch.bind(self);self.fetch=function(i,n){if(typeof i==='string'&&isE(i))i=toP(i);else if(i instanceof URL)i=toP(i.href);return of(i,n);};}if(typeof self.importScripts==='function'){const oi=self.importScripts.bind(self);self.importScripts=function(...u){return oi(...u.map(x=>isE(String(x))?toP(String(x)):x));};}})(${wCfg});\n`;
  }

  const closedShadowRoots = new WeakMap<Element, ShadowRoot>();
  const maskedNativeFns = new WeakMap<Function, string>();
  const loadedModules = new Set<string>();
  let isInsideAgentAction = false;

  function maskAsNative<T extends Function>(fn: T, name?: string): T {
    maskedNativeFns.set(fn, `function ${name ?? fn.name ?? ""}() { [native code] }`);
    return fn;
  }

  const NativeXHR = window.XMLHttpRequest;
  const NativeXHROpen = NativeXHR.prototype.open;
  const NativeXHRSend = NativeXHR.prototype.send;
  const NativeXHRSetHeader = NativeXHR.prototype.setRequestHeader;
  const NativeEval = window.eval;
  const NativeFunction = window.Function;
  const NativeObjectDefineProperty = Object.defineProperty;
  const NativeBlob = window.Blob;
  const NativeCreateObjectURL = window.URL?.createObjectURL?.bind(window.URL);
  const blobUrlToJsText = new Map<string, string>();
  const workerBlobUrlCache = new Map<string, string>();
  type RawPostMessageFn = (
    this: Window,
    message: unknown,
    targetOriginOrOptions?: string | WindowPostMessageOptions,
    transfer?: Transferable[],
  ) => void;
  const NativePostMessage = (Window.prototype.postMessage ??
    window.postMessage) as unknown as RawPostMessageFn;
  const NativeMessageChannel = window.MessageChannel;
  const NativePortPostMessage = MessagePort.prototype.postMessage;
  const NativeCreateElement = Document.prototype.createElement;
  const NativeAppendChild = Node.prototype.appendChild;
  const NativeRemove = Element.prototype.remove;
  const NativeScriptNonceSet = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "nonce")?.set;
  const NativeNodeTextContentSet = Object.getOwnPropertyDescriptor(Node.prototype, "textContent")?.set;

  // --- Remote Cross-Origin Window Wrapper ---
  const remoteWindowCache = new WeakMap<object, Window>();

  function isCrossOriginWindow(w: unknown): w is Window {
    if (!w || (typeof w !== "object" && typeof w !== "function")) return false;
    try {
      void (w as Window).document;
      return false;
    } catch {
      return true;
    }
  }

  function wrapRemoteWindow<T>(rawWin: T): T {
    if (!rawWin || !isCrossOriginWindow(rawWin)) return rawWin;
    let cached = remoteWindowCache.get(rawWin as unknown as object);
    if (cached) return cached as unknown as T;

    cached = new Proxy(rawWin as unknown as Window, {
      get(target, prop) {
        if (prop === "postMessage") {
          return function postMessage(
            message: unknown,
            targetOriginOrOptions?: string | WindowPostMessageOptions,
            transfer?: Transferable[],
          ) {
            if (typeof targetOriginOrOptions === "string") {
              const rewritten = toProxyOriginStr(targetOriginOrOptions);
              return transfer !== undefined
                ? target.postMessage(message, rewritten, transfer)
                : target.postMessage(message, rewritten);
            }
            if (
              targetOriginOrOptions &&
              typeof targetOriginOrOptions === "object" &&
              typeof targetOriginOrOptions.targetOrigin === "string"
            ) {
              return target.postMessage(message, {
                ...targetOriginOrOptions,
                targetOrigin: toProxyOriginStr(targetOriginOrOptions.targetOrigin),
              });
            }
            return target.postMessage(message, targetOriginOrOptions as string, transfer);
          };
        }
        const val = (target as unknown as Record<PropertyKey, unknown>)[prop];
        return typeof val === "function" ? (val as Function).bind(target) : val;
      },
      set(target, prop, value) {
        if (prop === "location" && typeof value === "string") {
          (target as unknown as { location: string }).location = toProxyUrl(value);
          return true;
        }
        (target as unknown as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    });
    remoteWindowCache.set(rawWin as unknown as object, cached);
    return cached as unknown as T;
  }

  function makeDOMStringList(items: readonly string[]): DOMStringList {
    const arr = Array.from(items);
    const list: Record<PropertyKey, unknown> = {
      get length() {
        return arr.length;
      },
      item(i: number) {
        return i >= 0 && i < arr.length ? arr[i]! : null;
      },
      contains(s: string) {
        return arr.includes(String(s));
      },
      [Symbol.iterator]() {
        return arr[Symbol.iterator]();
      },
    };
    for (let i = 0; i < arr.length; i++) {
      Object.defineProperty(list, i, { value: arr[i], enumerable: true });
    }
    return Object.freeze(list) as unknown as DOMStringList;
  }

  function createVirtualLocation(win: Window, isTopFrame: boolean) {
    const realLoc = win.location;
    function getParsed() {
      const realHref = fromProxyUrl(realLoc.href);
      try {
        return new URL(realHref);
      } catch {
        return {
          href: realHref,
          origin: targetOrigin,
          protocol: "https:",
          host: "",
          hostname: "",
          port: "",
          pathname: "",
          search: "",
          hash: "",
        };
      }
    }
    function navigateTo(val: unknown) {
      const s = String(val);
      if (s.startsWith("#")) {
        realLoc.hash = s;
        return;
      }
      realLoc.href = toProxyUrl(s, fromProxyUrl(realLoc.href));
    }

    const vLoc = {
      get href() { return getParsed().href; },
      set href(val: string) { navigateTo(val); },
      get origin() { return getParsed().origin; },
      get protocol() { return getParsed().protocol; },
      set protocol(val: string) { const u = getParsed(); if (u instanceof URL) { u.protocol = String(val); navigateTo(u.href); } },
      get host() { return getParsed().host; },
      set host(val: string) { const u = getParsed(); if (u instanceof URL) { u.host = String(val); navigateTo(u.href); } },
      get hostname() { return getParsed().hostname; },
      set hostname(val: string) { const u = getParsed(); if (u instanceof URL) { u.hostname = String(val); navigateTo(u.href); } },
      get port() { return getParsed().port; },
      set port(val: string) { const u = getParsed(); if (u instanceof URL) { u.port = String(val); navigateTo(u.href); } },
      get pathname() { return getParsed().pathname; },
      set pathname(val: string) { const u = getParsed(); if (u instanceof URL) { u.pathname = String(val); navigateTo(u.href); } },
      get search() { return getParsed().search; },
      set search(val: string) { const u = getParsed(); if (u instanceof URL) { u.search = String(val); navigateTo(u.href); } },
      get hash() { return realLoc.hash; },
      set hash(val: string) { realLoc.hash = String(val); },
      get ancestorOrigins() {
        if (isTopFrame) return makeDOMStringList([]);
        const out: string[] = [];
        try {
          const raw = realLoc.ancestorOrigins;
          for (let i = 0; i < raw.length; i++) {
            const entry = raw[i]!;
            if (entry === hostOrigin) break;
            try {
              const decoded = decodeProxyHost(new URL(entry).hostname);
              if (decoded) out.push(decoded);
            } catch {}
          }
        } catch {}
        return makeDOMStringList(out);
      },
      assign(url: string) { realLoc.assign(toProxyUrl(String(url), fromProxyUrl(realLoc.href))); },
      replace(url: string) { realLoc.replace(toProxyUrl(String(url), fromProxyUrl(realLoc.href))); },
      reload() { realLoc.reload(); },
      toString() { return getParsed().href; },
      valueOf() { return vLoc; },
      [Symbol.toPrimitive]() { return getParsed().href; },
    } as unknown as Location;

    return { vLoc, navigateTo };
  }

  function patchWindow(win: Window & typeof globalThis, isTopFrame: boolean): void {
    if (!win || win.__HARNESS_PROXY_WIN_PATCHED__) return;
    try {
      Object.defineProperty(win, "__HARNESS_PROXY_WIN_PATCHED__", { value: true, enumerable: false });
    } catch {
      return;
    }

    const { vLoc, navigateTo } = createVirtualLocation(win, isTopFrame);

    let vTop: Window = win;
    if (!isTopFrame) {
      let cur: Window = win;
      try {
        while (cur.parent && cur.parent !== cur && cur.parent !== realTop) cur = cur.parent;
        vTop = wrapRemoteWindow(cur);
      } catch {
        vTop = win;
      }
    }

    installRuntime({
      window: win as unknown as Record<string, unknown>,
      document: win.document as unknown as Record<string, unknown>,
      virtualLocation: vLoc as unknown as Record<string, unknown>,
      virtualTop: vTop as unknown as Record<string, unknown>,
      onLocationSet: navigateTo,
      rewriteCode: (src) => rewriteCodeInBrowser(src, false),
      rewriteImport: (spec) =>
        typeof spec === "string" && isExternalHttpUrl(spec) ? toProxyUrl(spec) : spec,
      rewriteImportMetaUrl: (u) => fromProxyUrl(u),
    });

    // Function.prototype.toString masking + AST source scrubbing
    if (win.Function?.prototype) {
      const origFnToString = win.Function.prototype.toString;
      const maskedToString = maskAsNative(function (this: Function) {
        if (maskedNativeFns.has(this)) return maskedNativeFns.get(this)!;
        const raw = origFnToString.call(this);
        return typeof raw === "string" && !raw.includes("[native code]")
          ? scrubRewrittenSource(raw)
          : raw;
      }, "toString");
      try { win.Function.prototype.toString = maskedToString; } catch {}
    }

    // Mark Agent-dispatched synthetic events for virtual event.isTrusted
    if (win.EventTarget?.prototype?.dispatchEvent) {
      const origDispatch = win.EventTarget.prototype.dispatchEvent;
      win.EventTarget.prototype.dispatchEvent = maskAsNative(function (
        this: EventTarget,
        ev: Event,
      ) {
        if (isInsideAgentAction && ev && typeof ev === "object") markSyntheticEvent(ev);
        return origDispatch.call(this, ev);
      }, "dispatchEvent");
    }

    // Error.prepareStackTrace URL scrubbing
    const ErrCtor = win.Error as ErrorConstructor & {
      prepareStackTrace?: (err: Error, frames: Array<{ getFileName(): string; getFunctionName(): string; getLineNumber(): number; getColumnNumber(): number }>) => string;
    };
    if (ErrCtor && !ErrCtor.prepareStackTrace) {
      try {
        ErrCtor.prepareStackTrace = (err, frames) => {
          const lines = [`${err.name}: ${err.message}`];
          for (const f of frames) {
            const rawFile = f.getFileName ? f.getFileName() : "";
            const cleanFile = rawFile && rawFile.includes(PROXY_SUFFIX) ? fromProxyUrl(rawFile) : rawFile;
            const fnName = f.getFunctionName ? f.getFunctionName() : "";
            const loc = cleanFile ? `${cleanFile}:${f.getLineNumber()}:${f.getColumnNumber()}` : "<anonymous>";
            lines.push(`    at ${fnName ? `${fnName} (${loc})` : loc}`);
          }
          return lines.join("\n");
        };
      } catch {}
    }

    // Dynamic code execution hooks
    if (typeof win.eval === "function") {
      const origEval = win.eval;
      try {
        win.eval = maskAsNative(function (x: unknown) {
          return origEval(typeof x === "string" ? rewriteCodeInBrowser(x, false) : (x as string));
        }, "eval") as typeof win.eval;
      } catch {}
    }

    function wrapFunctionCtor(OrigCtor: FunctionConstructor, name: string): FunctionConstructor {
      const Wrapped = maskAsNative(function (this: unknown, ...args: string[]) {
        if (args.length > 0 && typeof args[args.length - 1] === "string") {
          const next = args.slice();
          next[next.length - 1] = rewriteCodeInBrowser(next[next.length - 1]!, false);
          return OrigCtor.apply(this, next);
        }
        return OrigCtor.apply(this, args);
      }, name) as unknown as FunctionConstructor;
      Object.defineProperty(Wrapped, "prototype", {
        value: OrigCtor.prototype,
        writable: true,
        configurable: true,
      });
      try {
        Object.defineProperty(OrigCtor.prototype, "constructor", { value: Wrapped, configurable: true, writable: true });
      } catch {}
      return Wrapped;
    }

    try {
      win.Function = wrapFunctionCtor(win.Function, "Function");
      const AsyncFn = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;
      if (AsyncFn && AsyncFn !== win.Function) wrapFunctionCtor(AsyncFn, "AsyncFunction");
      const GenFn = Object.getPrototypeOf(function* () {}).constructor as FunctionConstructor;
      if (GenFn && GenFn !== win.Function) wrapFunctionCtor(GenFn, "GeneratorFunction");
    } catch {}

    for (const timerName of ["setTimeout", "setInterval"] as const) {
      const origTimer = win[timerName].bind(win);
      (win as unknown as Record<string, unknown>)[timerName] = maskAsNative(function (
        fn: TimerHandler,
        delay?: number,
        ...rest: unknown[]
      ) {
        if (typeof fn === "string") fn = rewriteCodeInBrowser(fn, false);
        return origTimer(fn, delay, ...rest);
      }, timerName);
    }

    if (win.Reflect) {
      const origRGet = win.Reflect.get;
      const origRSet = win.Reflect.set;
      try {
        win.Reflect.get = maskAsNative(function get(target: object, prop: PropertyKey, receiver?: unknown) {
          if (target === win || target === win.document) {
            if (prop === "location") return vLoc;
            if (prop === "top" && target === win) return vTop;
          }
          return origRGet.call(win.Reflect, target, prop, receiver);
        }, "get");
        win.Reflect.set = maskAsNative(function set(target: object, prop: PropertyKey, val: unknown, receiver?: unknown) {
          if ((target === win || target === win.document) && prop === "location") {
            navigateTo(val);
            return true;
          }
          if (target === win && prop === "top") return false;
          return origRSet.call(win.Reflect, target, prop, val, receiver);
        }, "set");
      } catch {}
    }

    // Virtual cookie map (shared by Document.prototype.cookie, fetch, and XHR rotation hooks)
    const virtualCookies = new Map<string, { readonly value: string; readonly expiresAt: number | null }>();
    if (Array.isArray(cfg.initialCookies)) {
      const now = Date.now();
      for (const c of cfg.initialCookies) {
        if (c && c.name && (c.expiresAt == null || c.expiresAt > now)) {
          virtualCookies.set(String(c.name), { value: String(c.value ?? ""), expiresAt: c.expiresAt ?? null });
        }
      }
    }

    function applyProxySetCookieHeader(headerVal: string | null): void {
      if (!headerVal) return;
      try {
        const list = headerVal.startsWith("[") ? JSON.parse(headerVal) : decodeBase64UrlJson(headerVal);
        if (!Array.isArray(list)) return;
        const now = Date.now();
        let curHost = "";
        let curPath = "/";
        try {
          const u = new URL(fromProxyUrl(win.location.href));
          curHost = u.hostname;
          curPath = u.pathname || "/";
        } catch {}

        for (const c of list as Array<{ name?: string; value?: string; domain?: string; path?: string; expiresAt?: number | null }>) {
          if (!c || !c.name) continue;
          if (curHost && c.domain && !cookieDomainMatches(curHost, c.domain)) continue;
          if (c.path && !cookiePathMatches(curPath, c.path)) continue;
          if (c.expiresAt != null && c.expiresAt <= now) {
            virtualCookies.delete(String(c.name));
          } else {
            virtualCookies.set(String(c.name), { value: String(c.value ?? ""), expiresAt: c.expiresAt ?? null });
          }
        }
      } catch {}
    }

    // attachShadow -> capture closed shadow roots
    if (win.Element?.prototype?.attachShadow) {
      const origAttachShadow = win.Element.prototype.attachShadow;
      win.Element.prototype.attachShadow = maskAsNative(function (this: Element, init: ShadowRootInit) {
        const root = origAttachShadow.call(this, init);
        if (init && init.mode === "closed") closedShadowRoots.set(this, root);
        return root;
      }, "attachShadow");
    }

    // Request, Response.url, fetch (with ReadableStream buffering), EventSource
    if (typeof win.Request === "function") {
      const OrigRequest = win.Request;
      const ProxiedRequest = maskAsNative(function Request(input: RequestInfo | URL, init?: RequestInit) {
        if (typeof input === "string") input = resolveUrlForBrowser(input);
        else if (input instanceof win.URL) input = resolveUrlForBrowser(input.href);
        return new OrigRequest(input, init);
      }, "Request") as unknown as typeof win.Request;
      ProxiedRequest.prototype = OrigRequest.prototype;
      try { win.Request = ProxiedRequest; } catch {}
    }

    if (win.Response?.prototype) {
      const urlDesc = Object.getOwnPropertyDescriptor(win.Response.prototype, "url");
      if (urlDesc?.get) {
        const origUrlGet = urlDesc.get;
        try {
          Object.defineProperty(win.Response.prototype, "url", {
            get() { return decodeUrlForGuest(origUrlGet.call(this)); },
            configurable: true,
          });
        } catch {}
      }
    }

    const consoleLogs: Array<{
      readonly level: string;
      readonly text: string;
      readonly timestamp: number;
    }> = [];
    try {
      Object.defineProperty(win, "__HARNESS_CONSOLE_LOGS__", {
        value: consoleLogs,
        enumerable: false,
        configurable: true,
      });
    } catch {}
    const pushConsoleLog = (level: string, text: string) => {
      if (consoleLogs.length >= 200) consoleLogs.shift();
      consoleLogs.push({ level, text: text.slice(0, 2000), timestamp: Date.now() });
    };
    const formatLogArgs = (args: unknown[]) =>
      args
        .map((a) => {
          if (typeof a === "string") return a;
          if (a instanceof Error) return a.stack || a.message;
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(" ");
    if (win.console) {
      for (const level of ["log", "warn", "error", "info"] as const) {
        const orig = win.console[level];
        if (typeof orig === "function") {
          const bound = orig.bind(win.console);
          try {
            win.console[level] = maskAsNative(function (...args: unknown[]) {
              try {
                pushConsoleLog(level, formatLogArgs(args));
              } catch {}
              return bound(...args);
            }, level);
          } catch {}
        }
      }
    }
    try {
      win.addEventListener("error", (ev: ErrorEvent) => {
        const msg = ev.error instanceof Error ? ev.error.stack || ev.error.message : ev.message;
        if (msg) pushConsoleLog("error", msg);
      });
      win.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => {
        const reason = ev.reason;
        const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
        pushConsoleLog("error", `Unhandled rejection: ${msg}`);
      });
    } catch {}

    if (typeof win.fetch === "function") {
      const origFetch = win.fetch.bind(win);
      win.fetch = maskAsNative(function fetch(input: RequestInfo | URL, init?: RequestInit) {
        const rawReqUrl =
          typeof input === "string"
            ? input
            : input instanceof win.URL
              ? input.href
              : input && typeof input === "object" && "url" in input && typeof input.url === "string"
                ? input.url
                : "";
        if (typeof input === "string") {
          input = resolveUrlForBrowser(input);
        } else if (input instanceof win.URL) {
          input = resolveUrlForBrowser(input.href);
        } else if (input && typeof input === "object" && "url" in input && typeof input.url === "string") {
          const rewritten = resolveUrlForBrowser(input.url);
          if (rewritten !== input.url) input = new win.Request(rewritten, input);
        }

        const handleRes = (res: Response) => {
          try {
            const hdr = res.headers.get("x-proxy-set-cookie");
            if (hdr) applyProxySetCookieHeader(hdr);
            if (res.status >= 400) {
              pushConsoleLog("network", `${res.status} fetch ${decodeUrlForGuest(res.url || rawReqUrl)}`);
            }
          } catch {}
          return res;
        };
        const handleErr = (err: unknown) => {
          try {
            const msg = err instanceof Error ? err.message : String(err);
            pushConsoleLog("network", `failed fetch ${decodeUrlForGuest(rawReqUrl)}: ${msg}`);
          } catch {}
          throw err;
        };

        if (init?.body && typeof win.ReadableStream === "function" && init.body instanceof win.ReadableStream) {
          const streamBody = init.body;
          return (async () => {
            const reader = streamBody.getReader();
            const chunks: Uint8Array[] = [];
            let total = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
              chunks.push(u8);
              total += u8.byteLength;
            }
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
            const nextInit: RequestInit & { duplex?: string } = { ...init, body: merged };
            delete nextInit.duplex;
            return origFetch(input, nextInit).then(handleRes, handleErr);
          })();
        }

        if (
          input instanceof win.Request &&
          input.body &&
          input.method !== "GET" &&
          input.method !== "HEAD" &&
          !init?.body
        ) {
          const reqObj = input;
          return (async () => {
            const buf = await reqObj.arrayBuffer();
            const nextInit: RequestInit & { duplex?: string } = {
              method: reqObj.method,
              headers: reqObj.headers,
              body: buf.byteLength > 0 ? buf : undefined,
              mode: reqObj.mode,
              credentials: reqObj.credentials,
              cache: reqObj.cache,
              redirect: reqObj.redirect,
              integrity: reqObj.integrity,
              referrer: reqObj.referrer,
              signal: reqObj.signal,
              ...(init ?? {}),
            };
            delete nextInit.duplex;
            return origFetch(reqObj.url, nextInit).then(handleRes, handleErr);
          })();
        }

        return origFetch(input, init).then(handleRes, handleErr);
      }, "fetch");
    }

    if (typeof win.EventSource === "function") {
      const OrigES = win.EventSource;
      const ProxiedES = maskAsNative(function EventSource(url: string | URL, init?: EventSourceInit) {
        const rewritten = typeof url === "string" ? resolveUrlForBrowser(url) : resolveUrlForBrowser(url.href);
        return init !== undefined ? new OrigES(rewritten, init) : new OrigES(rewritten);
      }, "EventSource") as unknown as typeof win.EventSource;
      ProxiedES.prototype = OrigES.prototype;
      try { win.EventSource = ProxiedES; } catch {}
    }

    // XMLHttpRequest
    if (win.XMLHttpRequest?.prototype) {
      const origXhrOpen = win.XMLHttpRequest.prototype.open;
      const syncedXhrs = new WeakSet<XMLHttpRequest>();
      win.XMLHttpRequest.prototype.open = maskAsNative(function (
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        ...rest: unknown[]
      ) {
        const nextUrl = typeof url === "string" ? resolveUrlForBrowser(url) : resolveUrlForBrowser(url.href);
        const guestXhrUrl = typeof url === "string" ? url : url.href;
        if (!syncedXhrs.has(this)) {
          syncedXhrs.add(this);
          this.addEventListener("readystatechange", () => {
            if (this.readyState >= 2) {
              try {
                const hdr = this.getResponseHeader("x-proxy-set-cookie");
                if (hdr) applyProxySetCookieHeader(hdr);
              } catch {}
            }
          });
          this.addEventListener("load", () => {
            try {
              if (this.status >= 400) {
                pushConsoleLog("network", `${this.status} xhr ${decodeUrlForGuest(this.responseURL || guestXhrUrl)}`);
              }
            } catch {}
          });
          this.addEventListener("error", () => {
            try {
              pushConsoleLog("network", `failed xhr ${decodeUrlForGuest(guestXhrUrl)}`);
            } catch {}
          });
        }
        return (origXhrOpen as Function).call(this, method, nextUrl, ...rest);
      }, "open");

      const rUrlDesc = Object.getOwnPropertyDescriptor(win.XMLHttpRequest.prototype, "responseURL");
      if (rUrlDesc?.get) {
        const origRUrlGet = rUrlDesc.get;
        try {
          Object.defineProperty(win.XMLHttpRequest.prototype, "responseURL", {
            get() { return decodeUrlForGuest(origRUrlGet.call(this)); },
            configurable: true,
          });
        } catch {}
      }
    }

    // WebSocket
    if (typeof win.WebSocket === "function") {
      const OrigWS = win.WebSocket;
      const ProxiedWS = maskAsNative(function WebSocket(url: string | URL, protocols?: string | string[]) {
        const rewritten = toProxyWsUrl(typeof url === "string" ? url : url.href);
        return protocols !== undefined ? new OrigWS(rewritten, protocols) : new OrigWS(rewritten);
      }, "WebSocket") as unknown as typeof win.WebSocket;
      ProxiedWS.prototype = OrigWS.prototype;
      Object.assign(ProxiedWS, {
        CONNECTING: OrigWS.CONNECTING,
        OPEN: OrigWS.OPEN,
        CLOSING: OrigWS.CLOSING,
        CLOSED: OrigWS.CLOSED,
      });
      try { win.WebSocket = ProxiedWS; } catch {}
    }

    // sendBeacon
    if (win.navigator && typeof win.navigator.sendBeacon === "function") {
      const origBeacon = win.navigator.sendBeacon.bind(win.navigator);
      try {
        win.navigator.sendBeacon = maskAsNative(function sendBeacon(url: string | URL, data?: BodyInit | null) {
          const s = typeof url === "string" ? url : url.href;
          return origBeacon(resolveUrlForBrowser(s), data);
        }, "sendBeacon");
      } catch {}
    }

    // Worker, SharedWorker, Worklet, WebTransport
    function resolveWorkerScriptUrl(s: string): string {
      const jsText = blobUrlToJsText.get(s);
      if (jsText !== undefined && NativeCreateObjectURL) {
        let workerBlobUrl = workerBlobUrlCache.get(s);
        if (!workerBlobUrl) {
          const rewritten = buildInlineWorkerPrelude(targetOrigin) + rewriteCodeInBrowser(jsText);
          workerBlobUrl = NativeCreateObjectURL(
            new NativeBlob([rewritten], { type: "application/javascript" }),
          );
          workerBlobUrlCache.set(s, workerBlobUrl);
        }
        return workerBlobUrl;
      }
      return resolveUrlForBrowser(s);
    }

    if (typeof win.Worker === "function") {
      const OrigWorker = win.Worker;
      const ProxiedWorker = maskAsNative(function Worker(scriptURL: string | URL, options?: WorkerOptions) {
        const s = typeof scriptURL === "string" ? scriptURL : scriptURL.href;
        const rw = resolveWorkerScriptUrl(s);
        return new OrigWorker(rw !== s ? rw : scriptURL, options);
      }, "Worker") as unknown as typeof win.Worker;
      ProxiedWorker.prototype = OrigWorker.prototype;
      try { win.Worker = ProxiedWorker; } catch {}
    }

    if (typeof win.SharedWorker === "function") {
      const OrigSW = win.SharedWorker;
      const ProxiedSW = maskAsNative(function SharedWorker(scriptURL: string | URL, options?: string | WorkerOptions) {
        const s = typeof scriptURL === "string" ? scriptURL : scriptURL.href;
        const rw = resolveWorkerScriptUrl(s);
        const target = rw !== s ? rw : scriptURL;
        return options !== undefined ? new OrigSW(target, options) : new OrigSW(target);
      }, "SharedWorker") as unknown as typeof win.SharedWorker;
      ProxiedSW.prototype = OrigSW.prototype;
      try { win.SharedWorker = ProxiedSW; } catch {}
    }

    const WinWorklet = (win as unknown as { Worklet?: { prototype?: { addModule?: Function } } }).Worklet;
    if (WinWorklet?.prototype?.addModule) {
      const origAdd = WinWorklet.prototype.addModule;
      WinWorklet.prototype.addModule = maskAsNative(function (
        this: unknown,
        moduleURL: string | URL,
        options?: unknown,
      ) {
        const s = typeof moduleURL === "string" ? moduleURL : moduleURL.href;
        const rw = resolveUrlForBrowser(s);
        const target = rw !== s ? rw : moduleURL;
        return options !== undefined ? origAdd.call(this, target, options) : origAdd.call(this, target);
      }, "addModule");
    }

    const WinWT = (win as unknown as { WebTransport?: new (url: string, opts?: unknown) => unknown }).WebTransport;
    if (typeof WinWT === "function") {
      const ProxiedWT = maskAsNative(function WebTransport(url: string | URL, options?: unknown) {
        const s = typeof url === "string" ? url : url.href;
        const rw = resolveUrlForBrowser(s);
        return options !== undefined ? new WinWT(rw, options) : new WinWT(rw);
      }, "WebTransport");
      ProxiedWT.prototype = WinWT.prototype;
      try { (win as unknown as Record<string, unknown>).WebTransport = ProxiedWT; } catch {}
    }

    // Non-blocking alert / confirm / prompt
    function notifyDialog(dialogType: "alert" | "confirm" | "prompt", message: unknown, defaultValue: unknown, result: unknown) {
      if (!isTopProxiedFrame) return;
      try {
        NativePostMessage.call(
          realParent,
          {
            type: "__proxy_dialog",
            dialogType,
            message: message === undefined ? "" : String(message),
            defaultValue: defaultValue === undefined ? undefined : String(defaultValue),
            result,
          },
          hostOrigin,
        );
      } catch {}
    }

    try {
      win.alert = maskAsNative(function alert(message?: unknown) {
        notifyDialog("alert", message, undefined, undefined);
      }, "alert");
      win.confirm = maskAsNative(function confirm(message?: string) {
        const policy = win.__HARNESS_DIALOG_POLICY__;
        if (policy) delete win.__HARNESS_DIALOG_POLICY__;
        // Fail closed so destructive confirmations are never silently auto-approved
        const res = policy && typeof policy.confirm === "boolean" ? policy.confirm : false;
        notifyDialog("confirm", message, undefined, res);
        return res;
      }, "confirm");
      win.prompt = maskAsNative(function prompt(message?: string, defaultValue = "") {
        const policy = win.__HARNESS_DIALOG_POLICY__;
        if (policy) delete win.__HARNESS_DIALOG_POLICY__;
        const res = policy && "prompt" in policy ? (policy.prompt ?? null) : null;
        notifyDialog("prompt", message, defaultValue, res);
        return res;
      }, "prompt");
    } catch {}

    // history.pushState / replaceState
    if (win.History?.prototype) {
      for (const method of ["pushState", "replaceState"] as const) {
        const orig = win.History.prototype[method];
        win.History.prototype[method] = maskAsNative(function (
          this: History,
          state: unknown,
          unused: string,
          url?: string | URL | null,
        ) {
          let nextUrl = url;
          if (typeof url === "string" && isExternalHttpUrl(url)) {
            const rewritten = toProxyUrl(url);
            try {
              const parsed = new URL(rewritten);
              nextUrl =
                parsed.origin === win.location.origin
                  ? `${parsed.pathname}${parsed.search}${parsed.hash}`
                  : rewritten;
            } catch {
              nextUrl = rewritten;
            }
          }
          const res = orig.call(this, state, unused, nextUrl);
          if (isTopFrame) notifyHostUrlChange();
          return res;
        }, method);
      }
    }

    // window.open, origin, parent, frameElement, opener
    function requestHostOpenUrl(rawTargetUrl: string): void {
      if (!realTop || realTop === win) return;
      const ua = (win.navigator as Navigator & { userActivation?: { readonly isActive?: boolean } })
        ?.userActivation;
      if (ua && !ua.isActive) return;
      try {
        const resolved = new URL(decodeUrlForGuest(rawTargetUrl), fromProxyUrl(win.location.href));
        if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
        NativePostMessage.call(
          realTop,
          { type: "__proxy_open_url", url: resolved.href },
          hostOrigin,
        );
      } catch {}
    }

    if (typeof win.open === "function") {
      win.open = maskAsNative(function open(url?: string | URL, target?: string) {
        const s = typeof url === "string" ? url : url instanceof win.URL ? url.href : undefined;
        const safeTarget = target === "_top" || target === "_parent" ? "_self" : target;
        if (safeTarget === "_self" && s !== undefined) {
          win.location.href = resolveUrlForBrowser(s);
          return win;
        }
        // Route popups via host using decoded upstream URL so sessionNonce never leaks to external tabs
        if (s !== undefined) {
          requestHostOpenUrl(s);
        }
        return null;
      }, "open");
    }

    // Disallow ServiceWorker registration on non-HTTPS upstream origins (mirrors browser Secure Context policy)
    if (targetOrigin.startsWith("http:") && win.navigator?.serviceWorker) {
      try {
        const sw = win.navigator.serviceWorker;
        Object.defineProperty(sw, "register", {
          value: maskAsNative(function register() {
            return Promise.reject(
              new DOMException("ServiceWorker registration is disallowed on non-HTTPS origins", "SecurityError"),
            );
          }, "register"),
          configurable: true,
        });
      } catch {}
    }

    try { Object.defineProperty(win, "origin", { get() { return targetOrigin; }, configurable: true }); } catch {}
    if (isTopFrame) {
      try { Object.defineProperty(win, "parent", { get() { return win; }, configurable: true }); } catch {}
      try { Object.defineProperty(win, "frameElement", { get() { return null; }, configurable: true }); } catch {}
    } else if (realParent && realParent !== win) {
      try { Object.defineProperty(win, "parent", { get() { return wrapRemoteWindow(realParent); }, configurable: true }); } catch {}
    }
    if (realOpener && realOpener !== win) {
      try { Object.defineProperty(win, "opener", { get() { return wrapRemoteWindow(realOpener); }, configurable: true }); } catch {}
    }

    // Document.prototype properties
    if (win.Document?.prototype) {
      for (const prop of ["URL", "documentURI", "referrer"] as const) {
        const desc = Object.getOwnPropertyDescriptor(win.Document.prototype, prop);
        if (desc?.get) {
          const origGet = desc.get;
          try {
            Object.defineProperty(win.Document.prototype, prop, {
              get() { return fromProxyUrl(origGet.call(this)); },
              configurable: true,
            });
          } catch {}
        }
      }

      const domDesc = Object.getOwnPropertyDescriptor(win.Document.prototype, "domain");
      if (domDesc?.get) {
        let virtualDomain = "";
        try { virtualDomain = new URL(targetOrigin).hostname; } catch {}
        try {
          Object.defineProperty(win.Document.prototype, "domain", {
            get() { return virtualDomain || fromProxyUrl(win.location.href); },
            set(val: unknown) { if (typeof val === "string" && val.trim()) virtualDomain = val.trim(); },
            configurable: true,
          });
        } catch {}
      }

      for (const wMethod of ["write", "writeln"] as const) {
        const origW = win.Document.prototype[wMethod];
        if (typeof origW === "function") {
          win.Document.prototype[wMethod] = maskAsNative(function (this: Document, ...args: string[]) {
            return origW.apply(this, args.map((a) => (typeof a === "string" ? rewriteHtmlFragment(a) : a)));
          }, wMethod);
        }
      }

      const cookieDesc = Object.getOwnPropertyDescriptor(win.Document.prototype, "cookie");
      if (cookieDesc?.get && cookieDesc.set) {
        try {
          Object.defineProperty(win.Document.prototype, "cookie", {
            get() {
              // Serve strictly from virtualCookies (never merge browser-native cookies, blocking Domain=proxy.localhost tossing)
              const now = Date.now();
              const entries: string[] = [];
              for (const [k, entry] of virtualCookies.entries()) {
                if (entry.expiresAt !== null && entry.expiresAt <= now) {
                  virtualCookies.delete(k);
                  continue;
                }
                entries.push(`${k}=${entry.value}`);
              }
              return entries.join("; ");
            },
            set(raw: unknown) {
              if (typeof raw !== "string") return;
              const parts = raw.split(";");
              const first = parts[0]!.trim();
              const eqFirst = first.indexOf("=");
              if (eqFirst > 0) {
                const name = first.slice(0, eqFirst).trim();
                const value = first.slice(eqFirst + 1).trim();
                let expiresAt: number | null = null;
                let hasHttpOnly = false;
                for (let i = 1; i < parts.length; i++) {
                  const seg = parts[i]!.trim();
                  if (!seg) continue;
                  const eqIdx = seg.indexOf("=");
                  const k = (eqIdx === -1 ? seg : seg.slice(0, eqIdx)).trim().toLowerCase();
                  const v = eqIdx === -1 ? "" : seg.slice(eqIdx + 1).trim();
                  if (k === "httponly") {
                    hasHttpOnly = true;
                  } else if (k === "max-age" && v) {
                    const secs = Number(v);
                    if (!Number.isNaN(secs)) expiresAt = secs <= 0 ? 0 : Date.now() + secs * 1000;
                  } else if (k === "expires" && v && expiresAt === null) {
                    const ts = Date.parse(v);
                    if (!Number.isNaN(ts)) expiresAt = ts;
                  }
                }
                if (hasHttpOnly || name.startsWith("__Host-")) return;

                if (expiresAt !== null && expiresAt <= Date.now()) virtualCookies.delete(name);
                else virtualCookies.set(name, { value, expiresAt });

                try {
                  const xhr = new NativeXHR();
                  NativeXHROpen.call(xhr, "POST", `${proxyScheme}//${win.location.host}/__proxy_api/cookie-write`, true);
                  NativeXHRSetHeader.call(xhr, "Content-Type", "application/json");
                  NativeXHRSend.call(xhr, JSON.stringify({ cookie: raw }));
                } catch {}
              }
            },
            configurable: true,
          });
        } catch {}
      }
    }

    if (win.Node?.prototype) {
      const baseDesc = Object.getOwnPropertyDescriptor(win.Node.prototype, "baseURI");
      if (baseDesc?.get) {
        const origBaseGet = baseDesc.get;
        try {
          Object.defineProperty(win.Node.prototype, "baseURI", {
            get() { return fromProxyUrl(origBaseGet.call(this)); },
            configurable: true,
          });
        } catch {}
      }
    }

    function resourceUrl(element: Element, name: string, url: string): string {
      const resolved = resolveUrlForBrowser(url);
      if (((element.tagName === "SCRIPT" && name === "src") ||
           (element.tagName === "LINK" && name === "href")) && element.getAttribute("integrity")?.trim()) {
        return withIntegrityHint(resolved);
      }
      return resolved;
    }

    // Element attributes, innerHTML/outerHTML, DOMParser, TrustedTypes
    if (win.Element?.prototype) {
      const origSetAttr = win.Element.prototype.setAttribute;
      const origGetAttr = win.Element.prototype.getAttribute;
      // Detached nodes can receive integrity after their URL.
      function markExistingUrl(element: Element) {
        if (element.isConnected) return;
        const name = element.tagName === "SCRIPT" ? "src" : element.tagName === "LINK" ? "href" : null;
        if (!name) return;
        const url = origGetAttr.call(element, name);
        if (url && withoutIntegrityHint(url) === url) {
          origSetAttr.call(element, name, withIntegrityHint(url));
        }
      }
      for (const Ctor of [win.HTMLScriptElement, win.HTMLLinkElement]) {
        if (!Ctor?.prototype) continue;
        const descriptor = Object.getOwnPropertyDescriptor(Ctor.prototype, "integrity");
        const set = descriptor?.set;
        if (!set || !descriptor?.configurable) continue;
        Object.defineProperty(Ctor.prototype, "integrity", {
          ...descriptor,
          set(value: string) {
            set.call(this, value);
            if (value) markExistingUrl(this);
          },
        });
      }
      const URL_ATTRS = new Set(["href", "src", "action", "poster", "data", "formaction"]);
      const SRCSET_ATTRS = new Set(["srcset", "imagesrcset"]);
      const EMBED_TAGS = new Set(["IFRAME", "FRAME", "OBJECT", "EMBED"]);
      win.Element.prototype.setAttribute = maskAsNative(function (this: Element, name: string, value: string) {
        const lower = String(name).toLowerCase();
        if (lower === "nonce") return;
        if (lower === "integrity" && value) markExistingUrl(this);
        if (URL_ATTRS.has(lower) && typeof value === "string") {
          const isEmbedAttr =
            EMBED_TAGS.has(this.tagName.toUpperCase()) && (lower === "src" || lower === "data");
          const resolved = isEmbedAttr ? resolveEmbedUrlForBrowser(value) : resourceUrl(this, lower, value);
          if (resolved !== value) return origSetAttr.call(this, name, resolved);
        }
        if (SRCSET_ATTRS.has(lower) && typeof value === "string") {
          return origSetAttr.call(this, name, rewriteSrcset(value));
        }
        if (lower === "style" && typeof value === "string") {
          return origSetAttr.call(this, name, rewriteCssUrls(value));
        }
        if (lower === "target" && (value === "_top" || value === "_parent")) {
          return origSetAttr.call(this, name, "_self");
        }
        return origSetAttr.call(this, name, value);
      }, "setAttribute");

      win.Element.prototype.getAttribute = maskAsNative(function (this: Element, name: string) {
        const val = origGetAttr.call(this, name);
        if (typeof val === "string" && URL_ATTRS.has(String(name).toLowerCase())) {
          return decodeUrlForGuest(withoutIntegrityHint(val));
        }
        return val;
      }, "getAttribute");

      for (const htmlProp of ["innerHTML", "outerHTML"] as const) {
        const desc = Object.getOwnPropertyDescriptor(win.Element.prototype, htmlProp);
        if (desc?.set) {
          const origSet = desc.set;
          try {
            Object.defineProperty(win.Element.prototype, htmlProp, {
              get: desc.get,
              set(val: unknown) { origSet.call(this, typeof val === "string" ? rewriteHtmlFragment(val) : val); },
              configurable: true,
            });
          } catch {}
        }
      }

      const origInsertAdj = win.Element.prototype.insertAdjacentHTML;
      if (typeof origInsertAdj === "function") {
        win.Element.prototype.insertAdjacentHTML = maskAsNative(function (
          this: Element,
          pos: InsertPosition,
          text: string,
        ) {
          return origInsertAdj.call(this, pos, typeof text === "string" ? rewriteHtmlFragment(text) : text);
        }, "insertAdjacentHTML");
      }
    }

    if (win.DOMParser?.prototype?.parseFromString) {
      const origParse = win.DOMParser.prototype.parseFromString;
      win.DOMParser.prototype.parseFromString = maskAsNative(function (
        this: DOMParser,
        str: string,
        type: DOMParserSupportedType,
      ) {
        if (typeof str === "string" && String(type).includes("html")) str = rewriteHtmlFragment(str);
        return origParse.call(this, str, type);
      }, "parseFromString");
    }

    const tt = (win as unknown as { trustedTypes?: { createPolicy?: Function } }).trustedTypes;
    if (tt && typeof tt.createPolicy === "function") {
      const origCreatePolicy = tt.createPolicy.bind(tt);
      try {
        tt.createPolicy = maskAsNative(function createPolicy(
          name: string,
          rules?: { createScriptURL?: Function; createHTML?: Function },
        ) {
          if (rules && typeof rules === "object") {
            const wrapped = { ...rules };
            if (typeof rules.createScriptURL === "function") {
              wrapped.createScriptURL = (input: unknown, ...rest: unknown[]) => {
                const res = rules.createScriptURL!(input, ...rest);
                return typeof res === "string" ? resolveUrlForBrowser(res) : res;
              };
            }
            if (typeof rules.createHTML === "function") {
              wrapped.createHTML = (input: unknown, ...rest: unknown[]) => {
                const res = rules.createHTML!(input, ...rest);
                return typeof res === "string" ? rewriteHtmlFragment(res) : res;
              };
            }
            return origCreatePolicy(name, wrapped);
          }
          return origCreatePolicy(name, rules);
        }, "createPolicy");
      } catch {}
    }

    // URL property setters & getters
    const protoUrlProps: Array<[Function | undefined, string, boolean?]> = [
      [win.HTMLAnchorElement, "href"],
      [win.HTMLAreaElement, "href"],
      [win.HTMLScriptElement, "src"],
      [win.HTMLImageElement, "src"],
      [win.HTMLLinkElement, "href"],
      [win.HTMLIFrameElement, "src", true],
      [win.HTMLObjectElement, "data", true],
      [win.HTMLEmbedElement, "src", true],
      [win.HTMLFormElement, "action"],
      [win.HTMLMediaElement, "src"],
      [win.HTMLSourceElement, "src"],
    ];
    for (const [Ctor, prop, isEmbed] of protoUrlProps) {
      if (!Ctor?.prototype) continue;
      const desc = Object.getOwnPropertyDescriptor(Ctor.prototype, prop);
      if (desc?.set && desc.get) {
        const origSet = desc.set;
        const origGet = desc.get;
        try {
          Object.defineProperty(Ctor.prototype, prop, {
            get() {
              const raw = origGet.call(this);
              return typeof raw === "string" ? decodeUrlForGuest(withoutIntegrityHint(raw)) : raw;
            },
            set(val: unknown) {
              origSet.call(
                this,
                typeof val === "string"
                  ? isEmbed
                    ? resolveEmbedUrlForBrowser(val)
                    : resourceUrl(this, prop, val)
                  : val,
              );
            },
            configurable: true,
          });
        } catch {}
      }
    }

    for (const Ctor of [win.HTMLAnchorElement, win.HTMLAreaElement]) {
      if (!Ctor?.prototype) continue;
      const hrefDesc = Object.getOwnPropertyDescriptor(Ctor.prototype, "href");
      if (!hrefDesc?.get) continue;
      for (const part of ["origin", "hostname", "host", "protocol", "port", "pathname"] as const) {
        const pDesc = Object.getOwnPropertyDescriptor(Ctor.prototype, part);
        if (!pDesc?.get) continue;
        const origPartGet = pDesc.get;
        try {
          Object.defineProperty(Ctor.prototype, part, {
            get() {
              const decodedHref = hrefDesc.get!.call(this);
              if (typeof decodedHref === "string" && (decodedHref.startsWith("http://") || decodedHref.startsWith("https://"))) {
                try { return new URL(decodedHref)[part]; } catch {}
              }
              return origPartGet.call(this);
            },
            set: pDesc.set,
            configurable: true,
          });
        } catch {}
      }
    }

    const protoSrcsetProps: Array<[Function | undefined, string]> = [
      [win.HTMLImageElement, "srcset"],
      [win.HTMLSourceElement, "srcset"],
      [win.HTMLLinkElement, "imageSrcset"],
    ];
    for (const [Ctor, prop] of protoSrcsetProps) {
      if (!Ctor?.prototype) continue;
      const desc = Object.getOwnPropertyDescriptor(Ctor.prototype, prop);
      if (desc?.set) {
        const origSet = desc.set;
        try {
          Object.defineProperty(Ctor.prototype, prop, {
            get: desc.get,
            set(val: unknown) { origSet.call(this, typeof val === "string" ? rewriteSrcset(val) : val); },
            configurable: true,
          });
        } catch {}
      }
    }

    if (win.CSSStyleDeclaration?.prototype?.setProperty) {
      const origSetProp = win.CSSStyleDeclaration.prototype.setProperty;
      win.CSSStyleDeclaration.prototype.setProperty = maskAsNative(function (
        this: CSSStyleDeclaration,
        prop: string,
        value: string | null,
        priority?: string,
      ) {
        if (typeof value === "string" && value.includes("url(")) value = rewriteCssUrls(value);
        return origSetProp.call(this, prop, value, priority);
      }, "setProperty");
    }

    // postMessage origin relay (in Chromium postMessage is an own property on `win`, not Window.prototype)
    const rawPm = (win.Window?.prototype?.postMessage ?? win.postMessage) as unknown as
      | RawPostMessageFn
      | undefined;
    if (typeof rawPm === "function") {
      const origPm = rawPm;
      const wrappedPm = maskAsNative(function (
        this: Window,
        message: unknown,
        targetOriginOrOptions?: string | WindowPostMessageOptions,
        transfer?: Transferable[],
      ) {
        const pmMode: "default" | "child" | "parent" =
          this === realParent && realParent !== win
            ? "parent"
            : this !== win && this !== realOpener
              ? "child"
              : "default";
        if (typeof targetOriginOrOptions === "string") {
          const rewritten = toProxyOriginStr(targetOriginOrOptions, pmMode);
          return transfer !== undefined
            ? origPm.call(this, message, rewritten, transfer)
            : origPm.call(this, message, rewritten);
        }
        if (
          targetOriginOrOptions &&
          typeof targetOriginOrOptions === "object" &&
          typeof targetOriginOrOptions.targetOrigin === "string"
        ) {
          return origPm.call(this, message, {
            ...targetOriginOrOptions,
            targetOrigin: toProxyOriginStr(targetOriginOrOptions.targetOrigin, pmMode),
          });
        }
        return origPm.call(this, message, targetOriginOrOptions, transfer);
      }, "postMessage") as unknown as Window["postMessage"];
      if (win.Window?.prototype?.postMessage) {
        try { win.Window.prototype.postMessage = wrappedPm; } catch {}
      }
      try { win.postMessage = wrappedPm; } catch {}
    }

    if (win.MessageEvent?.prototype) {
      const origDesc = Object.getOwnPropertyDescriptor(win.MessageEvent.prototype, "origin");
      if (origDesc?.get) {
        const origGet = origDesc.get;
        try {
          Object.defineProperty(win.MessageEvent.prototype, "origin", {
            get() {
              const raw = origGet.call(this);
              if (typeof raw === "string" && raw.includes(PROXY_SUFFIX)) {
                try {
                  const decoded = decodeProxyHost(new URL(raw).hostname);
                  if (decoded) return decoded;
                } catch {}
              }
              return raw;
            },
            configurable: true,
          });
        } catch {}
      }
      const srcDesc = Object.getOwnPropertyDescriptor(win.MessageEvent.prototype, "source");
      if (srcDesc?.get) {
        const origSrcGet = srcDesc.get;
        try {
          Object.defineProperty(win.MessageEvent.prototype, "source", {
            get() { return wrapRemoteWindow(origSrcGet.call(this)); },
            configurable: true,
          });
        } catch {}
      }
    }

    // Passkey graceful degradation
    if (win.PublicKeyCredential) {
      try {
        Object.defineProperty(win.PublicKeyCredential, "isUserVerifyingPlatformAuthenticatorAvailable", {
          value: () => Promise.resolve(false),
          writable: true,
          configurable: true,
        });
      } catch {}
      try {
        Object.defineProperty(win.PublicKeyCredential, "isConditionalMediationAvailable", {
          value: () => Promise.resolve(false),
          writable: true,
          configurable: true,
        });
      } catch {}
    }

    // Bidirectional virtual blob: URLs + Zero-XHR Blob Worker rewriting
    const jsBlobTexts = new WeakMap<Blob, string>();
    if (typeof win.Blob === "function" && win.URL && typeof win.URL.createObjectURL === "function") {
      const OrigBlob = win.Blob;
      const ProxiedBlob = maskAsNative(function Blob(parts?: BlobPart[], options?: BlobPropertyBag) {
        const blob = options !== undefined ? new OrigBlob(parts, options) : new OrigBlob(parts);
        const type = options?.type ? String(options.type).toLowerCase() : "";
        if ((type.includes("javascript") || type.includes("ecmascript")) && Array.isArray(parts)) {
          try {
            const dec = new TextDecoder();
            const chunks: string[] = [];
            let ok = true;
            for (const p of parts) {
              if (typeof p === "string") chunks.push(p);
              else if (p instanceof ArrayBuffer) chunks.push(dec.decode(p));
              else if (ArrayBuffer.isView(p)) chunks.push(dec.decode(p));
              else { ok = false; break; }
            }
            if (ok) jsBlobTexts.set(blob, chunks.join(""));
          } catch {}
        }
        return blob;
      }, "Blob") as unknown as typeof win.Blob;
      ProxiedBlob.prototype = OrigBlob.prototype;
      try { win.Blob = ProxiedBlob; } catch {}

      const origCreateObjectURL = win.URL.createObjectURL.bind(win.URL);
      win.URL.createObjectURL = maskAsNative(function createObjectURL(obj: Blob | MediaSource) {
        // Keep raw JS Blob untouched here (Worker prelude is ONLY applied in new Worker/SharedWorker
        // so <script src="blob:..."> never redefines __W!)
        const realUrl = origCreateObjectURL(obj);
        if (typeof realUrl === "string" && realUrl.startsWith("blob:")) {
          const m = realUrl.match(/^blob:https?:\/\/[^/]+(\/.*)$/);
          if (m) {
            const virtualUrl = `blob:${targetOrigin}${m[1]}`;
            virtualBlobToReal.set(virtualUrl, realUrl);
            realBlobToVirtual.set(realUrl, virtualUrl);
            if (obj instanceof OrigBlob && jsBlobTexts.has(obj)) {
              blobUrlToJsText.set(virtualUrl, jsBlobTexts.get(obj)!);
            }
            return virtualUrl;
          }
        }
        return realUrl;
      }, "createObjectURL");

      if (typeof win.URL.revokeObjectURL === "function") {
        const origRevoke = win.URL.revokeObjectURL.bind(win.URL);
        win.URL.revokeObjectURL = maskAsNative(function revokeObjectURL(url: string) {
          blobUrlToJsText.delete(url);
          const workerUrl = workerBlobUrlCache.get(url);
          if (workerUrl) {
            workerBlobUrlCache.delete(url);
            origRevoke(workerUrl);
          }
          const realUrl = virtualBlobToReal.get(url);
          if (realUrl) {
            virtualBlobToReal.delete(url);
            realBlobToVirtual.delete(realUrl);
            return origRevoke(realUrl);
          }
          return origRevoke(url);
        }, "revokeObjectURL");
      }
    }

    // StyleSheet.prototype.href decoding
    if (win.StyleSheet?.prototype) {
      const ssHrefDesc = Object.getOwnPropertyDescriptor(win.StyleSheet.prototype, "href");
      if (ssHrefDesc?.get) {
        const origSsHrefGet = ssHrefDesc.get;
        try {
          Object.defineProperty(win.StyleSheet.prototype, "href", {
            get() {
              const raw = origSsHrefGet.call(this);
              return typeof raw === "string" ? decodeUrlForGuest(raw) : raw;
            },
            configurable: true,
          });
        } catch {}
      }
    }

    // 3-Way UA / Client-Hints alignment
    if (cfg.spoofedNavigator && win.Navigator?.prototype) {
      const sn = cfg.spoofedNavigator;
      try {
        Object.defineProperty(win.Navigator.prototype, "userAgent", {
          get: maskAsNative(function userAgent() { return sn.userAgent; }, "get userAgent"),
          configurable: true,
        });
      } catch {}
      try {
        Object.defineProperty(win.Navigator.prototype, "appVersion", {
          get: maskAsNative(function appVersion() { return sn.appVersion; }, "get appVersion"),
          configurable: true,
        });
      } catch {}
      try {
        const frozenBrands = Object.freeze(sn.brands.map((b) => Object.freeze({ ...b })));
        const frozenFullList = Object.freeze(
          (sn.fullVersionList ?? sn.brands).map((b) => Object.freeze({ ...b })),
        );
        const spoofedUad = {
          get brands() { return frozenBrands; },
          get mobile() { return Boolean(sn.mobile); },
          get platform() { return sn.platform || "macOS"; },
          getHighEntropyValues: maskAsNative(async function getHighEntropyValues(hints: readonly string[]) {
            const out: Record<string, unknown> = {
              brands: frozenBrands,
              mobile: Boolean(sn.mobile),
              platform: sn.platform || "macOS",
            };
            const list = Array.isArray(hints) ? hints : [];
            if (list.includes("fullVersionList")) out.fullVersionList = frozenFullList;
            if (list.includes("uaFullVersion")) out.uaFullVersion = sn.uaFullVersion ?? "";
            if (list.includes("architecture")) out.architecture = "arm";
            if (list.includes("bitness")) out.bitness = "64";
            if (list.includes("model")) out.model = "";
            if (list.includes("platformVersion")) out.platformVersion = "15.0.0";
            if (list.includes("wow64")) out.wow64 = false;
            return out;
          }, "getHighEntropyValues"),
          toJSON: maskAsNative(function toJSON() {
            return { brands: frozenBrands, mobile: Boolean(sn.mobile), platform: sn.platform || "macOS" };
          }, "toJSON"),
        };
        Object.defineProperty(win.Navigator.prototype, "userAgentData", {
          get: maskAsNative(function userAgentData() { return spoofedUad; }, "get userAgentData"),
          configurable: true,
        });
      } catch {}
    }

    // Performance.getEntries* URL scrubbing
    if (win.Performance?.prototype) {
      for (const m of ["getEntries", "getEntriesByType", "getEntriesByName"] as const) {
        const origM = win.Performance.prototype[m];
        if (typeof origM !== "function") continue;
        (win.Performance.prototype as unknown as Record<string, unknown>)[m] = maskAsNative(
          function (this: Performance, ...args: unknown[]) {
            const entries = (origM as Function).apply(this, args) as PerformanceEntryList;
            return entries.map((e) => {
              if (e && typeof e.name === "string" && e.name.includes(PROXY_SUFFIX)) {
                return new Proxy(e, {
                  get(t, p) {
                    if (p === "name") return fromProxyUrl(t.name);
                    const v = (t as unknown as Record<PropertyKey, unknown>)[p];
                    return typeof v === "function" ? (v as Function).bind(t) : v;
                  },
                });
              }
              return e;
            });
          },
          m,
        );
      }
    }

    // HTMLIFrameElement.prototype.contentWindow & contentDocument
    if (win.HTMLIFrameElement?.prototype) {
      const cwDesc = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, "contentWindow");
      if (cwDesc?.get) {
        const origCwGet = cwDesc.get;
        try {
          Object.defineProperty(win.HTMLIFrameElement.prototype, "contentWindow", {
            get() {
              const cw = origCwGet.call(this);
              if (cw) {
                try {
                  if (cw.location && (cw.location.href === "about:blank" || cw.location.href === "about:srcdoc")) {
                    patchWindow(cw, false);
                  }
                } catch {
                  return wrapRemoteWindow(cw);
                }
              }
              return cw;
            },
            configurable: true,
          });
        } catch {}
      }
      const cdDesc = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, "contentDocument");
      if (cdDesc?.get) {
        const origCdGet = cdDesc.get;
        try {
          Object.defineProperty(win.HTMLIFrameElement.prototype, "contentDocument", {
            get() {
              const cd = origCdGet.call(this) as Document | null;
              if (cd?.defaultView) {
                try {
                  if (cd.defaultView.location.href === "about:blank" || cd.defaultView.location.href === "about:srcdoc") {
                    patchWindow(cd.defaultView as Window & typeof globalThis, false);
                  }
                } catch {}
              }
              return cd;
            },
            configurable: true,
          });
        } catch {}
      }
    }

    win.addEventListener(
      "click",
      (e) => {
        const target = e.target as Element | null;
        const anchor = target?.closest?.("a[href]");
        if (!anchor) return;
        const targetAttr = (anchor.getAttribute("target") || "").toLowerCase();
        if (targetAttr === "_top" || targetAttr === "_parent") anchor.setAttribute("target", "_self");
        if (targetAttr === "_blank") return;
        const rawHref = anchor.getAttribute("href");
        if (rawHref && isExternalHttpUrl(rawHref)) anchor.setAttribute("href", toProxyUrl(rawHref));
      },
      true,
    );

    win.addEventListener(
      "click",
      (e) => {
        if (e.defaultPrevented) return;
        const target = e.target as Element | null;
        const anchor = target?.closest?.("a[href]");
        if (!anchor) return;
        const targetAttr = (anchor.getAttribute("target") || "").toLowerCase();
        if (targetAttr !== "_blank") return;
        const rawHref = anchor.getAttribute("href");
        if (!rawHref) return;
        e.preventDefault();
        requestHostOpenUrl(rawHref);
      },
      false,
    );
  }

  patchWindow(window, isTopProxiedFrame);

  // --- Direct Host MessageChannel Bridge (one-shot server-minted regToken, zero cross-frame relay) ---
  const hostChannel = new NativeMessageChannel();
  const hostPort = hostChannel.port1;
  const privateModules = new Map<string, unknown>();

  function registerModule(id: string, api: unknown): void {
    privateModules.set(id, api);
  }

  function getPrivateModule(id: string): unknown {
    return privateModules.get(id);
  }

  // Private closure-only runtime passed ONLY to authenticated ensureModule() bundles (NEVER on window!)
  const privateRuntime: HarnessProxyRuntime = Object.freeze({
    closedShadowRoots,
    markSyntheticEvent,
    fromProxyUrl,
    toProxyUrl,
    registerModule,
    runAsAgentAction<T>(fn: () => T): T {
      isInsideAgentAction = true;
      try {
        return fn();
      } finally {
        isInsideAgentAction = false;
      }
    },
  });

  // --- Host Lifecycle Notifications ---
  function notifyHostUrlChange(): void {
    if (!isTopProxiedFrame) return;
    try {
      NativePostMessage.call(
        realParent,
        {
          type: "__proxy_url_change",
          url: fromProxyUrl(window.location.href),
          proxyUrl: window.location.href,
          title: document.title || "",
        },
        hostOrigin,
      );
    } catch {}
  }

  window.addEventListener("popstate", notifyHostUrlChange);
  window.addEventListener("hashchange", notifyHostUrlChange);
  if (isTopProxiedFrame && document.head) {
    let lastTitle = document.title;
    new MutationObserver(() => {
      if (lastTitle === document.title) return;
      lastTitle = document.title;
      notifyHostUrlChange();
    }).observe(document.head, { childList: true, subtree: true, characterData: true });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", notifyHostUrlChange);
  }
  window.addEventListener("load", () => {
    if (!isTopProxiedFrame) return;
    try {
      NativePostMessage.call(
        realParent,
        {
          type: "__proxy_ready",
          url: fromProxyUrl(window.location.href),
          proxyUrl: window.location.href,
          title: document.title || "",
        },
        hostOrigin,
      );
    } catch {}
  });
  window.addEventListener("beforeunload", () => {
    if (!isTopProxiedFrame || !realTop || realTop === window) return;
    try {
      NativePostMessage.call(
        realTop,
        {
          type: "__proxy_frame_unload",
          regToken: frameRegToken,
        },
        hostOrigin,
      );
    } catch {}
  });

  function serializeValue(val: unknown, depth = 0): unknown {
    if (val === null || val === undefined) return val;
    const t = typeof val;
    if (t === "string" || t === "number" || t === "boolean") return val;
    if (t === "bigint") return val.toString();
    if (t === "symbol") return String(val);
    if (t === "function") return `[Function: ${(val as Function).name || "anonymous"}]`;
    if (val instanceof Error) return { __error: true, name: val.name, message: val.message, stack: val.stack };
    if (typeof Node !== "undefined" && val instanceof Node) {
      return {
        __node: true,
        nodeType: val.nodeType,
        nodeName: val.nodeName,
        textContent: (val.textContent || "").slice(0, 200),
      };
    }
    if (depth >= 5) return String(val);
    if (Array.isArray(val)) return val.slice(0, 2000).map((item) => serializeValue(item, depth + 1));
    try {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).slice(0, 200)) {
        out[k] = serializeValue((val as Record<string, unknown>)[k], depth + 1);
      }
      return out;
    } catch {
      return String(val);
    }
  }

  function isCspEvalError(err: unknown): boolean {
    if (!err) return false;
    if (err instanceof EvalError) return true;
    const msg = err instanceof Error ? err.message : String(err);
    return /Content Security Policy|unsafe-eval/i.test(msg);
  }

  function evalViaNonceScript(exprCode: string): unknown {
    if (!preludeNonce) {
      throw new EvalError("CSP blocked eval and no prelude nonce is available");
    }
    const slotKey = `__harness_csp_eval_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    let settled = false;
    let ok = false;
    let val: unknown;
    let err: unknown;
    NativeObjectDefineProperty(window, slotKey, {
      configurable: true,
      enumerable: false,
      value: (isOk: boolean, payload: unknown) => {
        settled = true;
        ok = isOk;
        if (isOk) val = payload;
        else err = payload;
      },
    });
    const scriptEl = NativeCreateElement.call(document, "script") as HTMLScriptElement;
    // Use saved native setters so guest property hooks cannot intercept preludeNonce or script text
    if (NativeScriptNonceSet) NativeScriptNonceSet.call(scriptEl, preludeNonce);
    else scriptEl.nonce = preludeNonce;
    const scriptBody = `(function(){const __cb=window[${JSON.stringify(slotKey)}];try{delete window[${JSON.stringify(slotKey)}];}catch{}try{__cb(true,(${exprCode}));}catch(e){__cb(false,e);}})();`;
    if (NativeNodeTextContentSet) NativeNodeTextContentSet.call(scriptEl, scriptBody);
    else scriptEl.textContent = scriptBody;
    const container = document.head || document.documentElement || document.body;
    try {
      NativeAppendChild.call(container, scriptEl);
    } finally {
      try {
        NativeRemove.call(scriptEl);
      } catch {}
      try {
        delete (window as unknown as Record<string, unknown>)[slotKey];
      } catch {}
    }
    if (!settled) {
      throw new EvalError("Nonce script execution did not complete");
    }
    if (!ok) throw err;
    return val;
  }

  function runModuleViaNonceScript(bundleCode: string): void {
    if (!preludeNonce) {
      throw new EvalError("CSP blocked Function constructor and no prelude nonce is available");
    }
    const slotKey = `__harness_csp_mod_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    let settled = false;
    let err: unknown;
    NativeObjectDefineProperty(window, slotKey, {
      configurable: true,
      enumerable: false,
      value: {
        rt: privateRuntime,
        done: (e?: unknown) => {
          settled = true;
          err = e;
        },
      },
    });
    const scriptEl = NativeCreateElement.call(document, "script") as HTMLScriptElement;
    if (NativeScriptNonceSet) NativeScriptNonceSet.call(scriptEl, preludeNonce);
    else scriptEl.nonce = preludeNonce;
    const scriptBody = `(function(){const __s=window[${JSON.stringify(slotKey)}];try{delete window[${JSON.stringify(slotKey)}];}catch{}try{(function(__harnessProxyRuntime,__harnessPrivateRuntime){${bundleCode}})(__s.rt,__s.rt);__s.done();}catch(e){__s.done(e);}})();`;
    if (NativeNodeTextContentSet) NativeNodeTextContentSet.call(scriptEl, scriptBody);
    else scriptEl.textContent = scriptBody;
    const container = document.head || document.documentElement || document.body;
    try {
      NativeAppendChild.call(container, scriptEl);
    } finally {
      try {
        NativeRemove.call(scriptEl);
      } catch {}
      try {
        delete (window as unknown as Record<string, unknown>)[slotKey];
      } catch {}
    }
    if (!settled) {
      throw new EvalError("Nonce module execution did not complete");
    }
    if (err !== undefined) throw err;
  }

  async function runEvalCode(code: string, args?: readonly unknown[]): Promise<unknown> {
    if (args !== undefined) {
      const wrapped = rewriteCodeInBrowser(`(async (__harnessModule, ...__args) => {\n${code}\n})`, false);
      let fn: (getMod: (id: string) => unknown, ...a: readonly unknown[]) => unknown;
      try {
        fn = NativeEval(wrapped) as (getMod: (id: string) => unknown, ...a: readonly unknown[]) => unknown;
      } catch (err) {
        if (isCspEvalError(err) && preludeNonce) {
          fn = evalViaNonceScript(wrapped) as (
            getMod: (id: string) => unknown,
            ...a: readonly unknown[]
          ) => unknown;
        } else {
          throw err;
        }
      }
      return await fn(getPrivateModule, ...args);
    }
    let result: unknown;
    const rewritten = rewriteCodeInBrowser(code, false);
    try {
      result = NativeEval(rewritten);
    } catch (syncErr) {
      if (isCspEvalError(syncErr) && preludeNonce) {
        try {
          result = evalViaNonceScript(rewritten);
        } catch (nonceErr) {
          const isParseOrIncomplete =
            nonceErr instanceof SyntaxError ||
            (nonceErr instanceof EvalError && nonceErr.message === "Nonce script execution did not complete");
          if (isParseOrIncomplete) {
            if (/\bawait\b/.test(code)) {
              try {
                result = evalViaNonceScript(
                  rewriteCodeInBrowser(`(async () => (\n${rewritten}\n))()`, false),
                );
              } catch {
                result = evalViaNonceScript(
                  rewriteCodeInBrowser(`(async () => {\n${rewritten}\n})()`, false),
                );
              }
            } else {
              result = evalViaNonceScript(
                rewriteCodeInBrowser(`(async () => {\n${rewritten}\n})()`, false),
              );
            }
          } else {
            throw nonceErr;
          }
        }
      } else if (syncErr instanceof SyntaxError && /\bawait\b/.test(code)) {
        try {
          result = NativeEval(rewriteCodeInBrowser(`(async () => (\n${code}\n))()`, false));
        } catch {
          result = NativeEval(rewriteCodeInBrowser(`(async () => {\n${code}\n})()`, false));
        }
      } else {
        throw syncErr;
      }
    }
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      result = await (result as PromiseLike<unknown>);
    }
    return result;
  }

  // --- Exclusive MessageChannel RPC Listener (ONLY hostPort received by window.top @ hostOrigin) ---
  hostPort.onmessage = async (event: MessageEvent) => {
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object") return;

    if (data.type === "__proxy_eval") {
      const requestId = String(data.requestId ?? "");
      const code = String(data.code ?? "");
      try {
        const value = await runEvalCode(code);
        NativePortPostMessage.call(hostPort, {
          type: "__proxy_eval_result",
          requestId,
          ok: true,
          value: serializeValue(value),
        });
      } catch (err) {
        const e = err as Error | undefined;
        NativePortPostMessage.call(hostPort, {
          type: "__proxy_eval_result",
          requestId,
          ok: false,
          error: {
            name: e?.name || "Error",
            message: e?.message || String(err),
            stack: e?.stack,
          },
        });
      }
      return;
    }

    if (data.type === "__proxy_ensure_module") {
      const requestId = String(data.requestId ?? "");
      const moduleId = String(data.moduleId ?? "");
      const bundleCode = String(data.bundleCode ?? "");
      try {
        if (!loadedModules.has(moduleId)) {
          try {
            // Pass privateRuntime strictly in closure scope (never exposed on global window!)
            const runner = new NativeFunction(
              "__harnessProxyRuntime",
              "__harnessPrivateRuntime",
              bundleCode,
            );
            runner(privateRuntime, privateRuntime);
          } catch (fnErr) {
            if (isCspEvalError(fnErr) && preludeNonce) {
              runModuleViaNonceScript(bundleCode);
            } else {
              throw fnErr;
            }
          }
          loadedModules.add(moduleId);
        }
        NativePortPostMessage.call(hostPort, {
          type: "__proxy_ensure_module_result",
          requestId,
          ok: true,
        });
      } catch (err) {
        const e = err as Error | undefined;
        NativePortPostMessage.call(hostPort, {
          type: "__proxy_ensure_module_result",
          requestId,
          ok: false,
          error: { name: e?.name || "Error", message: e?.message || String(err) },
        });
      }
      return;
    }

    if (data.type === "__proxy_invoke_frame") {
      const requestId = String(data.requestId ?? "");
      const code = String(data.code ?? "");
      const args = Array.isArray(data.args) ? data.args : undefined;
      try {
        const value = await runEvalCode(code, args);
        NativePortPostMessage.call(hostPort, {
          type: "__proxy_invoke_frame_result",
          requestId,
          ok: true,
          // Private module calls return structured data, including deeply nested trees.
          value: args === undefined ? serializeValue(value) : value,
        });
      } catch (err) {
        const e = err as Error | undefined;
        NativePortPostMessage.call(hostPort, {
          type: "__proxy_invoke_frame_result",
          requestId,
          ok: false,
          error: { name: e?.name || "Error", message: e?.message || String(err) },
        });
      }
    }
  };
  hostPort.start();

  // Transfer port2 directly to window.top with targetOrigin strictly locked to hostOrigin.
  // No intermediate proxied parent frame can intercept port2 or forge host RPCs.
  if (realTop && realTop !== window) {
    try {
      NativePostMessage.call(
        realTop,
        {
          type: "__proxy_frame_register",
          regToken: frameRegToken,
          isTopProxiedFrame,
          url: fromProxyUrl(window.location.href),
          proxyUrl: window.location.href,
          title: document.title || "",
          origin: targetOrigin,
        },
        hostOrigin,
        [hostChannel.port2],
      );
    } catch {}
  }
})();
