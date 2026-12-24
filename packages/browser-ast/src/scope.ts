import type { EstreeNode } from './types.ts';

export const SAFE_NEW_CTORS = new Set<string>([
  'Array', 'Object', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date', 'RegExp',
  'URL', 'URLSearchParams', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'ReferenceError', 'URIError', 'EvalError', 'AggregateError', 'Promise',
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray',
  'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
  'Float16Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array',
  'TextEncoder', 'TextDecoder', 'Headers', 'Request', 'Response',
  'FormData', 'Blob', 'File', 'AbortController', 'Event', 'CustomEvent', 'EventTarget',
]);

export type ScopeKind = 'program' | 'function' | 'block';

export class Scope {
  readonly isModule: boolean;
  readonly bindings = new Set<string>();
  readonly constNonWindow = new Set<string>();
  readonly numericVars = new Set<string>();
  hasEvalOrWith = false;

  constructor(readonly parent: Scope | null, readonly kind: ScopeKind, isModule = false) {
    this.isModule = isModule;
  }

  has(name: string): boolean {
    let s: Scope | null = this;
    while (s) {
      if (s.bindings.has(name)) return true;
      s = s.parent;
    }
    return false;
  }

  resolve(name: string): Scope | null {
    let s: Scope | null = this;
    while (s) {
      if (s.bindings.has(name)) return s;
      s = s.parent;
    }
    return null;
  }

  isConstNonWindow(name: string): boolean {
    let s: Scope | null = this;
    while (s) {
      if (s.bindings.has(name)) {
        return s.constNonWindow.has(name);
      }
      s = s.parent;
    }
    return false;
  }

  isProvablyNumericVar(name: string): boolean {
    let s: Scope | null = this;
    while (s) {
      if (s.bindings.has(name)) {
        return !s.hasEvalOrWith && s.numericVars.has(name);
      }
      s = s.parent;
    }
    return false;
  }

  hoistScope(): Scope {
    let s: Scope = this;
    while (s.parent && s.kind === 'block') {
      s = s.parent;
    }
    return s;
  }

  markEvalOrWith(): void {
    let s: Scope | null = this;
    while (s && !s.hasEvalOrWith) {
      s.hasEvalOrWith = true;
      s = s.parent;
    }
  }
}

export function isProvablyNonWindowExpr(
  node: EstreeNode | null | undefined,
  scope: Scope | null = null,
): boolean {
  if (!node) return false;
  let cur: EstreeNode = node;
  while (cur.type === 'ParenthesizedExpression') {
    cur = cur.expression as EstreeNode;
  }
  switch (cur.type) {
    case 'ArrayExpression':
    case 'ObjectExpression':
    case 'Literal':
    case 'TemplateLiteral':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'ClassExpression':
    case 'MetaProperty':
    case 'Super':
    case 'UpdateExpression':
    case 'UnaryExpression':
    case 'BinaryExpression':
      return true;
    case 'NewExpression': {
      const callee = cur.callee as EstreeNode;
      return (
        callee.type === 'Identifier' &&
        SAFE_NEW_CTORS.has(callee.name as string) &&
        (!scope || !scope.has(callee.name as string))
      );
    }
    default:
      return false;
  }
}

export function isProvablyNumericExpr(
  node: EstreeNode | null | undefined,
  scope: Scope,
  isNumericId?: (scope: Scope, name: string) => boolean,
): boolean {
  if (!node) return false;
  let cur: EstreeNode = node;
  while (cur.type === 'ParenthesizedExpression') {
    cur = cur.expression as EstreeNode;
  }
  switch (cur.type) {
    case 'Literal':
      return (
        typeof cur.value === 'number' ||
        typeof cur.value === 'bigint' ||
        cur.bigint !== undefined
      );

    case 'Identifier':
      if (isNumericId) return isNumericId(scope, cur.name as string);
      return scope.isProvablyNumericVar(cur.name as string);

    case 'UpdateExpression':
      return true;

    case 'UnaryExpression':
      return cur.operator === '-' || cur.operator === '+' || cur.operator === '~';

    case 'BinaryExpression': {
      const op = cur.operator as string;
      if (op === '+') {
        return (
          isProvablyNumericExpr(cur.left as EstreeNode, scope, isNumericId) &&
          isProvablyNumericExpr(cur.right as EstreeNode, scope, isNumericId)
        );
      }
      return (
        op === '-' ||
        op === '*' ||
        op === '/' ||
        op === '%' ||
        op === '**' ||
        op === '|' ||
        op === '&' ||
        op === '^' ||
        op === '<<' ||
        op === '>>' ||
        op === '>>>'
      );
    }

    case 'ConditionalExpression':
      return (
        isProvablyNumericExpr(cur.consequent as EstreeNode, scope, isNumericId) &&
        isProvablyNumericExpr(cur.alternate as EstreeNode, scope, isNumericId)
      );

    case 'SequenceExpression': {
      const exprs = cur.expressions as EstreeNode[];
      return isProvablyNumericExpr(exprs[exprs.length - 1], scope, isNumericId);
    }

    default:
      return false;
  }
}

export function collectPatternNames(
  pattern: EstreeNode | null | undefined,
  target: Set<string>,
): void {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      target.add(pattern.name as string);
      break;
    case 'AssignmentPattern':
      collectPatternNames(pattern.left as EstreeNode, target);
      break;
    case 'RestElement':
      collectPatternNames(pattern.argument as EstreeNode, target);
      break;
    case 'ArrayPattern': {
      const elements = pattern.elements as Array<EstreeNode | null>;
      for (let i = 0; i < elements.length; i++) {
        if (elements[i]) collectPatternNames(elements[i], target);
      }
      break;
    }
    case 'ObjectPattern': {
      const props = pattern.properties as EstreeNode[];
      for (let i = 0; i < props.length; i++) {
        const prop = props[i]!;
        if (prop.type === 'RestElement') {
          collectPatternNames(prop.argument as EstreeNode, target);
        } else {
          collectPatternNames(prop.value as EstreeNode, target);
        }
      }
      break;
    }
  }
}

const COMPOUND_ALWAYS_NUMERIC = new Set<string>([
  '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '^=', '|=',
]);

export function analyzeScopes(ast: EstreeNode, isModule: boolean): WeakMap<EstreeNode, Scope> {
  const scopes = new WeakMap<EstreeNode, Scope>();
  const rootScope = new Scope(null, 'program', isModule);
  scopes.set(ast, rootScope);

  const candidateDeps = new Map<Scope, Map<string, Array<{ scope: Scope; expr: EstreeNode }>>>();
  const poisoned = new Map<Scope, Set<string>>();
  const deferredWrites: Array<{ scope: Scope; name: string; op: string; rhs: EstreeNode | null }> =
    [];
  const deferredConstNonWin: Array<{ scope: Scope; name: string; init: EstreeNode }> = [];

  function addDep(
    declScope: Scope,
    name: string,
    exprScope: Scope,
    expr: EstreeNode | null,
  ): void {
    let m = candidateDeps.get(declScope);
    if (!m) {
      m = new Map();
      candidateDeps.set(declScope, m);
    }
    let list = m.get(name);
    if (!list) {
      list = [];
      m.set(name, list);
    }
    if (expr !== null) {
      list.push({ scope: exprScope, expr });
    }
  }

  function poisonVar(declScope: Scope, name: string): void {
    let set = poisoned.get(declScope);
    if (!set) {
      set = new Set();
      poisoned.set(declScope, set);
    }
    set.add(name);
  }

  function poisonPattern(pattern: EstreeNode, scope: Scope, isDecl = false): void {
    const names = new Set<string>();
    collectPatternNames(pattern, names);
    for (const n of names) {
      if (isDecl) {
        poisonVar(scope, n);
      } else {
        deferredWrites.push({ scope, name: n, op: 'poison', rhs: null });
      }
    }
  }

  function declareVar(pattern: EstreeNode, scope: Scope): void {
    const hs = scope.hoistScope();
    if (hs.kind === 'program' && !hs.isModule) {
      const names = new Set<string>();
      collectPatternNames(pattern, names);
      for (const n of names) {
        if (n !== 'location' && n !== 'top') {
          hs.bindings.add(n);
        }
        poisonVar(hs, n);
      }
      return;
    }
    collectPatternNames(pattern, hs.bindings);
  }

  function visit(node: EstreeNode | null | undefined, scope: Scope): void {
    if (!node || typeof node !== 'object') return;

    switch (node.type) {
      case 'Program': {
        const body = node.body as EstreeNode[];
        for (let i = 0; i < body.length; i++) {
          visit(body[i], scope);
        }
        return;
      }

      case 'BlockStatement':
      case 'StaticBlock': {
        const blockScope = new Scope(scope, 'block', isModule);
        scopes.set(node, blockScope);
        const body = node.body as EstreeNode[];
        for (let i = 0; i < body.length; i++) {
          visit(body[i], blockScope);
        }
        return;
      }

      case 'WithStatement': {
        scope.markEvalOrWith();
        visit(node.object as EstreeNode, scope);
        visit(node.body as EstreeNode, scope);
        return;
      }

      case 'SwitchStatement': {
        visit(node.discriminant as EstreeNode, scope);
        const switchScope = new Scope(scope, 'block', isModule);
        scopes.set(node, switchScope);
        const cases = node.cases as EstreeNode[];
        for (let i = 0; i < cases.length; i++) {
          const c = cases[i]!;
          if (c.test) visit(c.test as EstreeNode, switchScope);
          const consequent = c.consequent as EstreeNode[];
          for (let j = 0; j < consequent.length; j++) {
            visit(consequent[j], switchScope);
          }
        }
        return;
      }

      case 'ForStatement': {
        const forScope = new Scope(scope, 'block', isModule);
        scopes.set(node, forScope);
        if (node.init) visit(node.init as EstreeNode, forScope);
        if (node.test) visit(node.test as EstreeNode, forScope);
        if (node.update) visit(node.update as EstreeNode, forScope);
        visit(node.body as EstreeNode, forScope);
        return;
      }

      case 'ForInStatement':
      case 'ForOfStatement': {
        const forScope = new Scope(scope, 'block', isModule);
        scopes.set(node, forScope);
        const left = node.left as EstreeNode;
        if (left.type === 'VariableDeclaration') {
          const decls = left.declarations as EstreeNode[];
          for (let i = 0; i < decls.length; i++) {
            const decl = decls[i]!;
            const id = decl.id as EstreeNode;
            const targetScope = left.kind === 'var' ? forScope.hoistScope() : forScope;
            if (left.kind === 'var') {
              declareVar(id, forScope);
            } else {
              collectPatternNames(id, forScope.bindings);
            }
            poisonPattern(id, targetScope, true);
            visit(id, forScope);
            if (decl.init) visit(decl.init as EstreeNode, forScope);
          }
        } else {
          poisonPattern(left, forScope, false);
          visit(left, forScope);
        }
        visit(node.right as EstreeNode, forScope);
        visit(node.body as EstreeNode, forScope);
        return;
      }

      case 'CatchClause': {
        const catchScope = new Scope(scope, 'block', isModule);
        scopes.set(node, catchScope);
        if (node.param) {
          const param = node.param as EstreeNode;
          collectPatternNames(param, catchScope.bindings);
          poisonPattern(param, catchScope, true);
          visit(param, catchScope);
        }
        visit(node.body as EstreeNode, catchScope);
        return;
      }

      case 'VariableDeclaration': {
        const decls = node.declarations as EstreeNode[];
        const kind = node.kind as string;
        for (let i = 0; i < decls.length; i++) {
          const decl = decls[i]!;
          const id = decl.id as EstreeNode;
          const init = (decl.init as EstreeNode | null) ?? null;
          const declScope = kind === 'var' ? scope.hoistScope() : scope;
          if (kind === 'var') {
            declareVar(id, scope);
          } else {
            collectPatternNames(id, scope.bindings);
            if (kind === 'const' && id.type === 'Identifier' && init) {
              deferredConstNonWin.push({ scope, name: id.name as string, init });
            }
          }

          if (id.type === 'Identifier') {
            if (!(kind === 'var' && declScope.kind === 'program' && !declScope.isModule)) {
              addDep(declScope, id.name as string, scope, init);
            }
          } else {
            poisonPattern(id, declScope, true);
          }

          visit(id, scope);
          if (init) visit(init, scope);
        }
        return;
      }

      case 'AssignmentExpression': {
        const left = node.left as EstreeNode;
        const right = node.right as EstreeNode;
        if (left.type === 'Identifier') {
          deferredWrites.push({
            scope,
            name: left.name as string,
            op: node.operator as string,
            rhs: right,
          });
        } else if (left.type === 'ArrayPattern' || left.type === 'ObjectPattern') {
          poisonPattern(left, scope, false);
        }
        visit(left, scope);
        visit(right, scope);
        return;
      }

      case 'CallExpression': {
        const callee = node.callee as EstreeNode;
        if (callee.type === 'Identifier' && callee.name === 'eval' && !node.optional) {
          scope.markEvalOrWith();
        }
        visit(callee, scope);
        const args = node.arguments as EstreeNode[];
        for (let i = 0; i < args.length; i++) {
          visit(args[i], scope);
        }
        return;
      }

      case 'FunctionDeclaration': {
        const id = node.id as EstreeNode | null;
        if (id) {
          const name = id.name as string;
          if (scope.kind === 'program' && !scope.isModule) {
            if (name !== 'location' && name !== 'top') {
              scope.bindings.add(name);
            }
          } else {
            scope.bindings.add(name);
          }
          poisonVar(scope, name);
        }
        const fnScope = new Scope(scope, 'function', isModule);
        scopes.set(node, fnScope);
        const params = node.params as EstreeNode[];
        for (let i = 0; i < params.length; i++) {
          const p = params[i]!;
          collectPatternNames(p, fnScope.bindings);
          poisonPattern(p, fnScope, true);
          visit(p, fnScope);
        }
        visit(node.body as EstreeNode, fnScope);
        return;
      }

      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        const fnScope = new Scope(scope, 'function', isModule);
        scopes.set(node, fnScope);
        const id = node.id as EstreeNode | null;
        if (id) {
          const name = id.name as string;
          fnScope.bindings.add(name);
          poisonVar(fnScope, name);
        }
        const params = node.params as EstreeNode[];
        for (let i = 0; i < params.length; i++) {
          const p = params[i]!;
          collectPatternNames(p, fnScope.bindings);
          poisonPattern(p, fnScope, true);
          visit(p, fnScope);
        }
        visit(node.body as EstreeNode, fnScope);
        return;
      }

      case 'ClassDeclaration': {
        const id = node.id as EstreeNode | null;
        if (id) {
          const name = id.name as string;
          scope.bindings.add(name);
          poisonVar(scope, name);
        }
        if (node.superClass) visit(node.superClass as EstreeNode, scope);
        visit(node.body as EstreeNode, scope);
        return;
      }

      case 'ClassExpression': {
        if (node.superClass) visit(node.superClass as EstreeNode, scope);
        const classScope = new Scope(scope, 'block', isModule);
        scopes.set(node, classScope);
        const id = node.id as EstreeNode | null;
        if (id) {
          const name = id.name as string;
          classScope.bindings.add(name);
          poisonVar(classScope, name);
        }
        visit(node.body as EstreeNode, classScope);
        return;
      }

      case 'ImportDeclaration': {
        const specs = node.specifiers as EstreeNode[];
        for (let i = 0; i < specs.length; i++) {
          const spec = specs[i]!;
          const local = spec.local as EstreeNode | undefined;
          if (local) {
            const name = local.name as string;
            scope.bindings.add(name);
            poisonVar(scope, name);
          }
        }
        return;
      }

      default: {
        for (const key in node) {
          if (
            key === 'type' ||
            key === 'start' ||
            key === 'end' ||
            key === 'loc' ||
            key === 'range'
          ) {
            continue;
          }
          const val = node[key];
          if (Array.isArray(val)) {
            for (let i = 0; i < val.length; i++) {
              const item = val[i] as EstreeNode | null;
              if (item && typeof item.type === 'string') {
                visit(item, scope);
              }
            }
          } else if (val && typeof (val as EstreeNode).type === 'string') {
            visit(val as EstreeNode, scope);
          }
        }
      }
    }
  }

  visit(ast, rootScope);

  for (let i = 0; i < deferredConstNonWin.length; i++) {
    const item = deferredConstNonWin[i]!;
    if (isProvablyNonWindowExpr(item.init, item.scope)) {
      item.scope.constNonWindow.add(item.name);
    }
  }

  for (let i = 0; i < deferredWrites.length; i++) {
    const w = deferredWrites[i]!;
    const declScope = w.scope.resolve(w.name);
    if (!declScope) continue;
    if (w.op === 'poison') {
      poisonVar(declScope, w.name);
    } else if (!COMPOUND_ALWAYS_NUMERIC.has(w.op)) {
      addDep(declScope, w.name, w.scope, w.rhs);
    }
  }

  for (const [declScope, depMap] of candidateDeps) {
    if (declScope.hasEvalOrWith) continue;
    const pSet = poisoned.get(declScope);
    for (const name of depMap.keys()) {
      if (!pSet || !pSet.has(name)) {
        declScope.numericVars.add(name);
      }
    }
  }

  const isCandidateNumeric = (sc: Scope, name: string): boolean => {
    const declScope = sc.resolve(name);
    return declScope !== null && !declScope.hasEvalOrWith && declScope.numericVars.has(name);
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const [declScope, depMap] of candidateDeps) {
      if (declScope.numericVars.size === 0) continue;
      for (const name of declScope.numericVars) {
        const deps = depMap.get(name);
        if (!deps) continue;
        for (let i = 0; i < deps.length; i++) {
          const dep = deps[i]!;
          if (!isProvablyNumericExpr(dep.expr, dep.scope, isCandidateNumeric)) {
            declScope.numericVars.delete(name);
            changed = true;
            break;
          }
        }
      }
    }
  }

  return scopes;
}
