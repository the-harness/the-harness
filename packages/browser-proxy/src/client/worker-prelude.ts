export interface WorkerPreludeOptions {
  readonly targetOrigin: string;
  readonly targetUrl: string;
  readonly proxyPort: number;
  readonly hostOrigin: string;
  readonly proxyScheme?: "http:" | "https:";
  readonly sessionNonce?: string;
  readonly partitionTag?: string;
}

export function buildWorkerPrelude({
  targetOrigin,
  targetUrl,
  proxyPort,
  hostOrigin,
  proxyScheme = "http:",
  sessionNonce = "",
  partitionTag = "",
}: WorkerPreludeOptions): string {
  const cfg = JSON.stringify({
    targetOrigin,
    targetUrl,
    proxyPort,
    hostOrigin,
    proxyScheme,
    sessionNonce,
    partitionTag,
  });

  return `/* __HARNESS_WORKER_PRELUDE__ */
(function(cfg) {
  if (self.__HARNESS_WORKER_PATCHED__) return;
  Object.defineProperty(self, '__HARNESS_WORKER_PATCHED__', { value: true, enumerable: false });

  const PROXY_SUFFIX = '.proxy.localhost';
  const SESSION_NONCE = (cfg.sessionNonce || '').toLowerCase();
  const PART_TAG = (cfg.partitionTag || '').toLowerCase();
  const PART_SUFFIX = /^t-[0-9a-f]{16}$/.test(PART_TAG) ? '.' + PART_TAG : '';
  const NONCE_SUFFIX = SESSION_NONCE ? '.' + SESSION_NONCE + PROXY_SUFFIX : PROXY_SUFFIX;
  const NONCE_RE = /^s-[0-9a-f]{32}$/;
  const PART_RE = /^t-[0-9a-f]{16}$/;
  const PORT_RE = /^pt-([1-9][0-9]{0,4})$/;
  const DNS_RE = /^[a-z0-9-]+(\\.[a-z0-9-]+)*$/;
  const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
  const REVERSE = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) REVERSE[ALPHABET.charCodeAt(i)] = i;
  const scheme = cfg.proxyScheme || (self.location && self.location.protocol === 'https:' ? 'https:' : 'http:');
  const wsScheme = scheme === 'https:' ? 'wss:' : 'ws:';
  const port = cfg.proxyPort;

  function b32Enc(str) {
    const bytes = new TextEncoder().encode(str);
    let bits = 0, val = 0, out = '';
    for (let i = 0; i < bytes.length; i++) {
      val = (val << 8) | bytes[i]; bits += 8;
      while (bits >= 5) { out += ALPHABET[(val >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) out += ALPHABET[(val << (5 - bits)) & 31];
    return out;
  }
  function b32Dec(str) {
    const clean = str.toLowerCase().replace(/\\./g, '');
    let bits = 0, val = 0, bytes = [];
    for (let i = 0; i < clean.length; i++) {
      const c = clean.charCodeAt(i);
      if (c >= 128 || REVERSE[c] === -1) throw new Error('bad b32');
      val = (val << 5) | REVERSE[c]; bits += 5;
      if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 255); bits -= 8; }
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
  function encOrigin(origin) {
    const u = new URL(origin);
    const s = u.protocol === 'https:' ? 's' : 'h';
    const pt = u.port ? '.pt-' + u.port : '';
    const h = u.hostname.toLowerCase();
    const labels = h.split('.');
    const last = labels[labels.length - 1] || '';
    const directOk = h && h !== 'host' && !h.endsWith(PROXY_SUFFIX) && DNS_RE.test(h) &&
      labels.every(l => l.length > 0 && l.length <= 63) &&
      last !== 'b32' && !PORT_RE.test(last) && !PART_RE.test(last) && !NONCE_RE.test(last) &&
      (h.length + pt.length + 2 + PART_SUFFIX.length + 35 + PROXY_SUFFIX.length <= 253);
    if (directOk) return h + pt + '.' + s + PART_SUFFIX;
    const b = b32Enc(u.origin.toLowerCase());
    const parts = [];
    for (let i = 0; i < b.length; i += 60) parts.push(b.slice(i, i + 60));
    return parts.join('.') + '.b32.' + s + PART_SUFFIX;
  }
  function decHost(hostname) {
    if (!hostname) return null;
    const h = hostname.split(':')[0].toLowerCase();
    if (!h.endsWith(PROXY_SUFFIX)) return null;
    let prefix = h.slice(0, -PROXY_SUFFIX.length);
    const labels = prefix.split('.').filter(Boolean);
    if (labels.length >= 2 && NONCE_RE.test(labels[labels.length - 1])) labels.pop();
    if (labels.length >= 2 && PART_RE.test(labels[labels.length - 1])) labels.pop();
    const s = labels.pop();
    if (s !== 's' && s !== 'h') return null;
    const proto = s === 's' ? 'https:' : 'http:';
    try {
      if (labels[labels.length - 1] === 'b32') {
        labels.pop();
        return new URL(b32Dec(labels.join('.'))).origin;
      }
      let pPart = '';
      const pm = labels.length >= 2 ? labels[labels.length - 1].match(PORT_RE) : null;
      if (pm) { labels.pop(); pPart = ':' + Number(pm[1]); }
      return new URL(proto + '//' + labels.join('.') + pPart).origin;
    } catch { return null; }
  }
  function fromProxy(u) {
    if (typeof u !== 'string') return u;
    try {
      const p = new URL(u);
      const o = decHost(p.hostname);
      return o ? o + p.pathname + p.search + p.hash : u;
    } catch { return u; }
  }
  function isExt(u) {
    if (typeof u !== 'string') return false;
    const t = u.trim();
    return t.startsWith('http://') || t.startsWith('https://') || t.startsWith('//');
  }
  function toProxy(u) {
    if (typeof u !== 'string') return u;
    const t = u.trim();
    if (!t || t.startsWith('data:') || t.startsWith('blob:')) return u;
    try {
      const p = new URL(t, cfg.targetUrl || cfg.targetOrigin);
      if (p.protocol !== 'http:' && p.protocol !== 'https:') return u;
      if (p.hostname.endsWith(PROXY_SUFFIX)) return u;
      return scheme + '//' + encOrigin(p.origin) + NONCE_SUFFIX + ':' + port + p.pathname + p.search + p.hash;
    } catch { return u; }
  }
  function toProxyWs(u) {
    if (typeof u !== 'string') return u;
    try {
      const base = (cfg.targetUrl || cfg.targetOrigin).replace(/^http/, 'ws');
      const p = new URL(u, base);
      if (p.protocol !== 'ws:' && p.protocol !== 'wss:') return u;
      if (p.hostname.endsWith(PROXY_SUFFIX)) return u;
      const httpO = (p.protocol === 'wss:' ? 'https:' : 'http:') + '//' + p.host;
      return wsScheme + '//' + encOrigin(httpO) + NONCE_SUFFIX + ':' + port + p.pathname + p.search;
    } catch { return u; }
  }

  function decodeWorkerBaseUrl() {
    const raw = self.location ? self.location.href : cfg.targetUrl;
    if (typeof raw === 'string' && raw.startsWith('blob:')) {
      const inner = raw.slice(5);
      const decoded = fromProxy(inner);
      if (decoded !== inner) return decoded;
    }
    const decoded = fromProxy(raw);
    return decoded && (decoded.startsWith('http://') || decoded.startsWith('https://')) ? decoded : (cfg.targetUrl || cfg.targetOrigin + '/');
  }
  const vLoc = new URL(decodeWorkerBaseUrl());
  const __W = self;
  const __D = Object.create(null);
  function toKey(p) {
    if (typeof p === 'string' || typeof p === 'number' || typeof p === 'symbol') return p;
    if (p != null && (typeof p === 'object' || typeof p === 'function')) {
      const tp = p[Symbol.toPrimitive];
      if (typeof tp === 'function') { const r = tp.call(p, 'string'); return typeof r === 'symbol' ? r : String(r); }
    }
    return String(p);
  }
  function $gw(o, p) { const k = toKey(p); if (k === 'location') return vLoc; if (k === 'top' && o === __W) return __W; return o[k]; }
  function $sw(o, p, v) { const k = toKey(p); if (k === 'location' || (k === 'top' && o === __W)) return v; o[k] = v; return v; }
  function $swOp(o, p, op, v) { return $sw(o, toKey(p), v); }
  function $dw(o, p) { const k = toKey(p); if (k === 'location' || (k === 'top' && o === __W)) return false; return delete o[k]; }
  function $upd(o, p, op, pre) { const k = toKey(p); const c = Number($gw(o, k)); const n = op === '++' ? c + 1 : c - 1; $sw(o, k, n); return pre ? n : c; }
  function $wd(o) { return o; }
  function $get(o, p) { const k = toKey(p); return o === __W || o === __D ? $gw(o, k) : o[k]; }
  function $set(o, p, v) { const k = toKey(p); return o === __W || o === __D ? $sw(o, k, v) : (o[k] = v); }
  function $setOp(o, p, op, v) { const k = toKey(p); return o === __W || o === __D ? $swOp(o, k, op, v) : (o[k] = v); }
  function $del(o, p) { const k = toKey(p); return o === __W || o === __D ? $dw(o, k) : delete o[k]; }
  function $call(o, p, ...a) { const k = toKey(p); const f = o === __W || o === __D ? $gw(o, k) : o[k]; return f.apply(o, a); }
  function $callOpt(o, p, ...a) { if (o == null) return undefined; const k = toKey(p); const f = o === __W || o === __D ? $gw(o, k) : o[k]; return f == null ? undefined : f.apply(o, a); }
  function $it(o) { return o ? o.isTrusted : false; }
  function __rw(s) { return s; }
  function __rwArgs(a) { return a; }
  function __rwImport(s) { return isExt(s) ? toProxy(s) : s; }
  function __rwImportMetaUrl(u) { return fromProxy(u); }

  Object.defineProperty(self, '__W', { value: __W, writable: false, configurable: false, enumerable: false });
  Object.defineProperty(self, '__D', { value: __D, writable: false, configurable: false, enumerable: false });
  Object.defineProperty(self, '$se', { value: null, writable: false, configurable: false, enumerable: false });
  for (const [k, fn] of Object.entries({ $gw, $sw, $swOp, $dw, $upd, $wd, $get, $set, $setOp, $del, $call, $callOpt, $it, __rw, __rwArgs, __rwImport, __rwImportMetaUrl })) {
    try { Object.defineProperty(self, k, { value: fn, writable: false, configurable: false, enumerable: false }); } catch {}
  }

  if (typeof self.fetch === 'function') {
    const origFetch = self.fetch.bind(self);
    self.fetch = function(input, init) {
      if (typeof input === 'string' && isExt(input)) input = toProxy(input);
      else if (input instanceof URL) input = toProxy(input.href);
      else if (input && typeof input === 'object' && typeof input.url === 'string' && isExt(input.url)) {
        const rw = toProxy(input.url);
        if (rw !== input.url) input = new Request(rw, input);
      }
      return origFetch(input, init);
    };
  }
  if (typeof self.importScripts === 'function') {
    const origImportScripts = self.importScripts.bind(self);
    self.importScripts = function(...urls) {
      return origImportScripts(...urls.map(u => isExt(String(u)) ? toProxy(String(u)) : u));
    };
  }
  if (typeof self.WebSocket === 'function') {
    const OrigWS = self.WebSocket;
    function PWS(url, protos) {
      const rw = toProxyWs(String(url));
      return protos !== undefined ? new OrigWS(rw, protos) : new OrigWS(rw);
    }
    PWS.prototype = OrigWS.prototype;
    PWS.CONNECTING = OrigWS.CONNECTING;
    PWS.OPEN = OrigWS.OPEN;
    PWS.CLOSING = OrigWS.CLOSING;
    PWS.CLOSED = OrigWS.CLOSED;
    self.WebSocket = PWS;
  }
})(${cfg});
`;
}
