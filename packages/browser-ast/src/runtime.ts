import type { AstRuntimeOptions } from './types.ts';

const syntheticEvents = new WeakSet<object>();
const installedTargets = new WeakSet<Record<string, unknown>>();

export function markSyntheticEvent<T extends object>(ev: T): T {
  if (ev && (typeof ev === 'object' || typeof ev === 'function')) {
    syntheticEvents.add(ev);
  }
  return ev;
}

function createRuntime(env: AstRuntimeOptions): Record<string, unknown> {
  const __W = env.window;
  const __D = env.document ?? (Object.create(null) as Record<string, unknown>);
  const vLoc = env.virtualLocation ?? { href: 'https://example.com/' };
  const vTop = env.virtualTop ?? __W;
  const onLocationSet =
    env.onLocationSet ??
    ((val: unknown) => {
      vLoc.href = String(val);
    });

  function $it(obj: unknown): unknown {
    if (obj && (typeof obj === 'object' || typeof obj === 'function') && syntheticEvents.has(obj)) {
      return true;
    }
    return (obj as Record<string, unknown>).isTrusted;
  }

  function toPropertyKey(prop: unknown): PropertyKey {
    if (typeof prop === 'string' || typeof prop === 'number' || typeof prop === 'symbol') {
      return prop;
    }
    if (prop != null && (typeof prop === 'object' || typeof prop === 'function')) {
      const toPrim = (prop as { [Symbol.toPrimitive]?: (hint: string) => unknown })[
        Symbol.toPrimitive
      ];
      if (typeof toPrim === 'function') {
        const prim = toPrim.call(prop, 'string');
        return typeof prim === 'symbol' ? prim : String(prim);
      }
    }
    return String(prop);
  }

  function $gw(obj: unknown, prop: PropertyKey): unknown {
    const key = toPropertyKey(prop);
    if (key === 'location' && (obj === __W || obj === __D)) return vLoc;
    if (key === 'top' && obj === __W) return vTop;
    if (
      key === 'isTrusted' &&
      obj &&
      (typeof obj === 'object' || typeof obj === 'function') &&
      syntheticEvents.has(obj)
    ) {
      return true;
    }
    return (obj as Record<PropertyKey, unknown>)[key];
  }

  function $sw(obj: unknown, prop: PropertyKey, val: unknown): unknown {
    const key = toPropertyKey(prop);
    if (key === 'location' && (obj === __W || obj === __D)) {
      onLocationSet(val);
      return val;
    }
    if (key === 'top' && obj === __W) {
      return val;
    }
    (obj as Record<PropertyKey, unknown>)[key] = val;
    return val;
  }

  function applyCompound(cur: unknown, op: string, val: unknown): unknown {
    const a = cur as number;
    const b = val as number;
    switch (op) {
      case '+=': return (cur as string) + (val as string);
      case '-=': return a - b;
      case '*=': return a * b;
      case '/=': return a / b;
      case '%=': return a % b;
      case '**=': return a ** b;
      case '<<=': return a << b;
      case '>>=': return a >> b;
      case '>>>=': return a >>> b;
      case '&=': return a & b;
      case '^=': return a ^ b;
      case '|=': return a | b;
      default: return val;
    }
  }

  function $swOp(obj: unknown, prop: PropertyKey, op: string, val: unknown): unknown {
    const key = toPropertyKey(prop);
    const next = applyCompound($gw(obj, key), op, val);
    return $sw(obj, key, next);
  }

  function $dw(obj: unknown, prop: PropertyKey): boolean {
    const key = toPropertyKey(prop);
    if (key === 'location' && (obj === __W || obj === __D)) return false;
    if (key === 'top' && obj === __W) return false;
    return delete (obj as Record<PropertyKey, unknown>)[key];
  }

  function $upd(obj: unknown, prop: PropertyKey, op: '++' | '--', prefix: boolean): number {
    const key = toPropertyKey(prop);
    const isWin = obj === __W || obj === __D;
    const cur = isWin ? $gw(obj, key) : (obj as Record<PropertyKey, unknown>)[key];
    const num = Number(cur);
    const next = op === '++' ? num + 1 : num - 1;
    if (isWin) {
      $sw(obj, key, next);
    } else {
      (obj as Record<PropertyKey, unknown>)[key] = next;
    }
    return prefix ? next : num;
  }

  function createDestructProxy(
    target: object,
    overrides: Record<PropertyKey, () => unknown>,
  ): object {
    return new Proxy(target, {
      get(t, p) {
        if (Object.prototype.hasOwnProperty.call(overrides, p)) {
          return overrides[p]!();
        }
        const val = Reflect.get(t, p, t);
        return typeof val === 'function' ? (val as (...a: unknown[]) => unknown).bind(t) : val;
      },
    });
  }

  const wDestruct = createDestructProxy(__W, {
    location: () => vLoc,
    top: () => vTop,
  });
  const dDestruct = createDestructProxy(__D, {
    location: () => vLoc,
  });

  function $wd(obj: unknown, deep?: number): unknown {
    if (obj === __W) return wDestruct;
    if (obj === __D) return dDestruct;
    if (obj && (typeof obj === 'object' || typeof obj === 'function')) {
      if (syntheticEvents.has(obj)) {
        return createDestructProxy(obj, { isTrusted: () => true });
      }
      if (deep) {
        return new Proxy(obj, {
          get(t, p) {
            if (p === Symbol.iterator) {
              const iterFn = Reflect.get(t, p, t) as (() => Iterator<unknown>) | undefined;
              if (typeof iterFn !== 'function') return iterFn;
              return function wrappedIterator() {
                const it = iterFn.call(t);
                return {
                  next() {
                    const res = it.next();
                    return res.done ? res : { value: $wd(res.value, 1), done: false };
                  },
                  return: typeof it.return === 'function' ? () => it.return!() : undefined,
                  throw: typeof it.throw === 'function' ? (e: unknown) => it.throw!(e) : undefined,
                  [Symbol.iterator]() {
                    return this;
                  },
                };
              };
            }
            const val = Reflect.get(t, p, t);
            if (typeof val === 'function') {
              return (val as (...a: unknown[]) => unknown).bind(t);
            }
            return $wd(val, 1);
          },
        });
      }
    }
    return obj;
  }

  function $get(obj: unknown, prop: PropertyKey): unknown {
    const key = toPropertyKey(prop);
    if (obj === __W || obj === __D) return $gw(obj, key);
    if (
      key === 'isTrusted' &&
      obj &&
      (typeof obj === 'object' || typeof obj === 'function') &&
      syntheticEvents.has(obj)
    ) {
      return true;
    }
    return (obj as Record<PropertyKey, unknown>)[key];
  }

  function $set(obj: unknown, prop: PropertyKey, val: unknown): unknown {
    const key = toPropertyKey(prop);
    if (obj === __W || obj === __D) return $sw(obj, key, val);
    (obj as Record<PropertyKey, unknown>)[key] = val;
    return val;
  }

  function $setOp(obj: unknown, prop: PropertyKey, op: string, val: unknown): unknown {
    const key = toPropertyKey(prop);
    if (obj === __W || obj === __D) return $swOp(obj, key, op, val);
    const next = applyCompound((obj as Record<PropertyKey, unknown>)[key], op, val);
    (obj as Record<PropertyKey, unknown>)[key] = next;
    return next;
  }

  function $del(obj: unknown, prop: PropertyKey): boolean {
    const key = toPropertyKey(prop);
    if (obj === __W || obj === __D) return $dw(obj, key);
    return delete (obj as Record<PropertyKey, unknown>)[key];
  }

  function $call(obj: unknown, prop: PropertyKey, ...args: unknown[]): unknown {
    const key = toPropertyKey(prop);
    const fn = (obj === __W || obj === __D
      ? $gw(obj, key)
      : (obj as Record<PropertyKey, unknown>)[key]) as (...a: unknown[]) => unknown;
    return fn.apply(obj, args);
  }

  function $callOpt(obj: unknown, prop: PropertyKey, ...args: unknown[]): unknown {
    if (obj == null) return undefined;
    const key = toPropertyKey(prop);
    const fn = (obj === __W || obj === __D
      ? $gw(obj, key)
      : (obj as Record<PropertyKey, unknown>)[key]) as ((...a: unknown[]) => unknown) | null | undefined;
    if (fn == null) return undefined;
    return fn.apply(obj, args);
  }

  function __rw(input: unknown): unknown {
    if (typeof input !== 'string' || !input) return input;
    return env.rewriteCode ? env.rewriteCode(input) : input;
  }

  function __rwArgs(args: Iterable<unknown> | null | undefined): unknown {
    if (!args) return args;
    const arr = Array.from(args);
    if (arr.length > 0 && typeof arr[0] === 'string') {
      arr[0] = __rw(arr[0]);
    }
    return arr;
  }

  function __rwImport(specifier: unknown): unknown {
    return env.rewriteImport ? env.rewriteImport(specifier) : specifier;
  }

  function __rwImportMetaUrl(url: string): string {
    return env.rewriteImportMetaUrl ? env.rewriteImportMetaUrl(url) : url;
  }

  // Read-only membership view so guest scripts cannot call .add() to forge event.isTrusted
  const syntheticEventsView = Object.freeze({
    has(obj: unknown): boolean {
      return Boolean(
        obj &&
          (typeof obj === 'object' || typeof obj === 'function') &&
          syntheticEvents.has(obj as object),
      );
    },
  });

  return {
    __W,
    __D,
    $se: syntheticEventsView,
    $it,
    $gw,
    $sw,
    $swOp,
    $dw,
    $upd,
    $wd,
    $get,
    $set,
    $setOp,
    $del,
    $call,
    $callOpt,
    __rw,
    __rwArgs,
    __rwImport,
    __rwImportMetaUrl,
  };
}

export function installRuntime(options: AstRuntimeOptions): void {
  const rt = createRuntime(options);
  const target = options.window;
  installedTargets.add(target);
  const descriptors: PropertyDescriptorMap = {};
  for (const [key, value] of Object.entries(rt)) {
    descriptors[key] = {
      value,
      writable: false,
      configurable: false,
      enumerable: false,
    };
  }
  Object.defineProperties(target, descriptors);
}

function findMatchingClose(src: string, openIdx: number, openCh = '(', closeCh = ')'): number {
  let depth = 1;
  let quote: string | null = null;
  for (let i = openIdx + 1; i < src.length; i++) {
    const ch = src[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelArgs(str: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      args.push(str.slice(start, i));
      start = i + 1;
    }
  }
  args.push(str.slice(start));
  return args;
}

function splitTernary(
  body: string,
): { cond: string; consequent: string; alternate: string } | null {
  let depth = 0;
  let quote: string | null = null;
  let qIdx = -1;
  let nestedTernary = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0) {
      if (ch === '?' && body[i + 1] !== '.' && body[i + 1] !== '?') {
        if (qIdx === -1) qIdx = i;
        else nestedTernary++;
      } else if (ch === ':' && qIdx !== -1) {
        if (nestedTernary === 0) {
          return {
            cond: body.slice(0, qIdx),
            consequent: body.slice(qIdx + 1, i),
            alternate: body.slice(i + 1),
          };
        }
        nestedTernary--;
      }
    }
  }
  return null;
}

function replaceCallPattern(
  src: string,
  fnName: string,
  replacer: (inner: string) => string | null,
): string {
  const token = `${fnName}(`;
  let out = '';
  let idx = 0;
  while (idx < src.length) {
    const pos = src.indexOf(token, idx);
    if (pos === -1) {
      out += src.slice(idx);
      break;
    }
    if (pos > 0 && /[A-Za-z0-9_$]/.test(src[pos - 1]!)) {
      out += src.slice(idx, pos + token.length);
      idx = pos + token.length;
      continue;
    }
    const openIdx = pos + fnName.length;
    const closeIdx = findMatchingClose(src, openIdx);
    if (closeIdx === -1) {
      out += src.slice(idx);
      break;
    }
    const inner = src.slice(openIdx + 1, closeIdx);
    const replaced = replacer(inner);
    if (replaced !== null) {
      out += src.slice(idx, pos) + replaced;
      idx = closeIdx + 1;
    } else {
      out += src.slice(idx, pos + token.length);
      idx = pos + token.length;
    }
  }
  return out;
}

function scrubInlineTernariesOnce(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '(') {
      const closeIdx = findMatchingClose(src, i);
      if (closeIdx !== -1) {
        const body = src.slice(i + 1, closeIdx);
        const parts = splitTernary(body);
        if (parts) {
          const { cond, consequent, alternate } = parts;
          const isWinGuard = cond.includes('===__W');
          const isTrustedGuard = cond.startsWith('$it(') && consequent.trim() === 'true';
          if (isWinGuard || isTrustedGuard) {
            let restored = alternate;
            const tmpMatch = cond.match(/^\((\$o\d+)=([\s\S]+)\)===__W/);
            if (tmpMatch) {
              const tmpName = tmpMatch[1]!;
              const initExpr = tmpMatch[2]!;
              const tmpRe = new RegExp(`\\${tmpName}\\b`, 'g');
              restored = restored.replace(tmpRe, () => initExpr);
            }
            out += restored;
            i = closeIdx + 1;
            continue;
          }
        }
      }
    }
    out += src[i]!;
    i++;
  }
  return out;
}

export function scrubRewrittenSource(src: string): string {
  if (typeof src !== 'string' || !src) return src;
  if (!/(?:__W|__D|\$gw|\$sw|\$dw|\$upd|\$wd|\$it|\$se|\$get|\$set|\$del|\$call|__rw|\$o\d)/.test(src)) {
    return src;
  }

  let cur = src;
  cur = cur.replace(/\bvar \$o\d+(?:,\$o\d+)*;\n?/g, '');

  for (let pass = 0; pass < 8; pass++) {
    const prev = cur;

    cur = scrubInlineTernariesOnce(cur);
    cur = replaceCallPattern(cur, '$it', (inner) => `${inner}.isTrusted`);

    cur = replaceCallPattern(cur, '$gw', (inner) => {
      const args = splitTopLevelArgs(inner);
      if (args.length === 2 && args[0]!.trim() === '__W') {
        const p = args[1]!.trim();
        if (p === '"location"' || p === "'location'") return 'location';
        if (p === '"top"' || p === "'top'") return 'top';
      }
      return null;
    });

    cur = replaceCallPattern(cur, '$sw', (inner) => {
      const args = splitTopLevelArgs(inner);
      if (args.length === 3 && args[0]!.trim() === '__W') {
        const p = args[1]!.trim();
        if (p === '"location"' || p === "'location'") return `location=${args[2]}`;
        if (p === '"top"' || p === "'top'") return `top=${args[2]}`;
      }
      return null;
    });

    cur = replaceCallPattern(cur, '$get', (inner) => {
      const args = splitTopLevelArgs(inner);
      return args.length === 2 ? `${args[0]}[${args[1]}]` : null;
    });
    cur = replaceCallPattern(cur, '$set', (inner) => {
      const args = splitTopLevelArgs(inner);
      return args.length === 3 ? `${args[0]}[${args[1]}]=${args[2]}` : null;
    });
    cur = replaceCallPattern(cur, '$del', (inner) => {
      const args = splitTopLevelArgs(inner);
      return args.length === 2 ? `delete ${args[0]}[${args[1]}]` : null;
    });
    cur = replaceCallPattern(cur, '$call', (inner) => {
      const args = splitTopLevelArgs(inner);
      if (args.length < 2) return null;
      return `${args[0]}[${args[1]}](${args.slice(2).join(',')})`;
    });
    cur = replaceCallPattern(cur, '$callOpt', (inner) => {
      const args = splitTopLevelArgs(inner);
      if (args.length < 2) return null;
      return `${args[0]}?.[${args[1]}]?.(${args.slice(2).join(',')})`;
    });

    cur = replaceCallPattern(cur, '$swOp', (inner) => {
      const args = splitTopLevelArgs(inner);
      if (args.length !== 4) return null;
      const op = args[2]!.trim().slice(1, -1);
      if (args[0]!.trim() === '__W') {
        const p = args[1]!.trim();
        if (p === '"location"' || p === "'location'") return `location${op}${args[3]}`;
        if (p === '"top"' || p === "'top'") return `top${op}${args[3]}`;
      }
      return `${args[0]}[${args[1]}]${op}${args[3]}`;
    });

    cur = replaceCallPattern(cur, '$setOp', (inner) => {
      const args = splitTopLevelArgs(inner);
      if (args.length !== 4) return null;
      const op = args[2]!.trim().slice(1, -1);
      return `${args[0]}[${args[1]}]${op}${args[3]}`;
    });

    cur = replaceCallPattern(cur, '$upd', (inner) => {
      const args = splitTopLevelArgs(inner);
      if (args.length !== 4) return null;
      const op = args[2]!.trim().slice(1, -1);
      const prefix = args[3]!.trim() === 'true';
      const target = `${args[0]}[${args[1]}]`;
      return prefix ? `${op}${target}` : `${target}${op}`;
    });

    for (const fn of ['__rw', '__rwArgs', '__rwImport', '__rwImportMetaUrl']) {
      cur = replaceCallPattern(cur, fn, (inner) => inner);
    }
    cur = replaceCallPattern(cur, '$wd', (inner) => {
      const args = splitTopLevelArgs(inner);
      return args[0] ?? inner;
    });

    if (cur === prev) break;
  }

  return cur;
}
