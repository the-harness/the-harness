import MagicString from "magic-string";
import { parseModule, type ESTree } from "meriyah";

const ALWAYS_RESERVED_GLOBALS = new Set([
  "globalThis",
  "inspect",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "Object",
  "Function",
  "Array",
  "Promise",
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  "Proxy",
  "Reflect",
  "JSON",
  "Math",
  "Date",
  "RegExp",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Uint8Array",
  "ArrayBuffer",
  "URL",
  "URLSearchParams",
  "TextEncoder",
  "TextDecoder",
  "atob",
  "btoa",
  "structuredClone",
  "AbortController",
  "AbortSignal",
  "crypto",
  "undefined",
  "NaN",
  "Infinity",
]);

const STEP_HELPER = "__ptcStep";
const EXPORTS_HELPER = "__ptcExports";

export class PtcParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PtcParseError";
  }
}

type AstNode = ESTree.Node & { readonly start?: number; readonly end?: number };

function collectPatternNames(pattern: ESTree.Pattern | null | undefined, out: Set<string>): void {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier":
      out.add(pattern.name);
      break;
    case "ObjectPattern":
      for (const prop of pattern.properties) {
        if (prop.type === "Property") collectPatternNames(prop.value as ESTree.Pattern, out);
        else if (prop.type === "RestElement") collectPatternNames(prop.argument, out);
      }
      break;
    case "ArrayPattern":
      for (const elem of pattern.elements) collectPatternNames(elem, out);
      break;
    case "RestElement":
      collectPatternNames(pattern.argument, out);
      break;
    case "AssignmentPattern":
      collectPatternNames(pattern.left, out);
      break;
  }
}

function collectDeclaredNames(
  stmts: readonly ESTree.Statement[],
  out: Set<string>,
  varOnly = false,
): void {
  for (const stmt of stmts) {
    const inner =
      stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration"
        ? stmt.declaration
        : stmt;
    if (!inner || typeof inner !== "object") continue;
    if (inner.type === "VariableDeclaration") {
      if (!varOnly || inner.kind === "var") {
        for (const decl of inner.declarations) collectPatternNames(decl.id, out);
      }
    } else if (!varOnly && (inner.type === "FunctionDeclaration" || inner.type === "ClassDeclaration")) {
      if (inner.id) out.add(inner.id.name);
    }
  }
}

function isReserved(
  name: string,
  reserved: ReadonlySet<string>,
  allowExports = false,
): boolean {
  return name === STEP_HELPER || (allowExports && name === EXPORTS_HELPER) || reserved.has(name);
}

function checkAssignTarget(
  target: ESTree.Pattern | ESTree.Expression,
  scope: ReadonlySet<string>,
  reserved: ReadonlySet<string>,
  allowExports: boolean,
): void {
  if (
    target.type === "MemberExpression" &&
    target.object.type === "Identifier" &&
    target.object.name === "globalThis" &&
    !scope.has("globalThis")
  ) {
    let propName: string | undefined;
    if (!target.computed && target.property.type === "Identifier") {
      propName = target.property.name;
    } else if (
      target.computed &&
      target.property.type === "Literal" &&
      typeof target.property.value === "string"
    ) {
      propName = target.property.value;
    }
    if (propName !== undefined && isReserved(propName, reserved, allowExports)) {
      throw new PtcParseError(`Cannot assign to reserved global 'globalThis.${propName}'`);
    }
  }
  const names = new Set<string>();
  collectPatternNames(target as ESTree.Pattern, names);
  for (const name of names) {
    if (isReserved(name, reserved, allowExports) && !scope.has(name)) {
      throw new PtcParseError(`Cannot assign to reserved global '${name}'`);
    }
  }
}

function getExportedName(node: ESTree.Identifier | ESTree.Literal): string {
  return node.type === "Identifier" ? node.name : String(node.value);
}

function walkNode(
  node: AstNode,
  s: MagicString,
  scope: ReadonlySet<string>,
  reserved: ReadonlySet<string>,
  isTopLevel: boolean,
  allowExports: boolean,
): void {
  switch (node.type) {
    case "ImportDeclaration":
    case "ImportExpression":
      throw new PtcParseError("import statements are not allowed in run_code");
    case "ExportAllDeclaration":
      throw new PtcParseError("export * is not allowed");
    case "ExportNamedDeclaration": {
      if (!allowExports) {
        throw new PtcParseError("import/export statements are not allowed in run_code");
      }
      if (!isTopLevel) {
        throw new PtcParseError("export declarations must be at top level");
      }
      if (node.source) {
        throw new PtcParseError("Re-export from external specifier is not allowed");
      }
      const start = (node as AstNode).start;
      const end = (node as AstNode).end;
      if (typeof start !== "number" || typeof end !== "number") return;
      if (node.declaration) {
        const decl = node.declaration as AstNode;
        if (typeof decl.start !== "number" || typeof decl.end !== "number") return;
        s.remove(start, decl.start);
        walkNode(decl, s, scope, reserved, true, allowExports);
        const exported = new Set<string>();
        if (node.declaration.type === "VariableDeclaration") {
          for (const d of node.declaration.declarations) collectPatternNames(d.id, exported);
        } else if (
          (node.declaration.type === "FunctionDeclaration" ||
            node.declaration.type === "ClassDeclaration") &&
          node.declaration.id
        ) {
          exported.add(node.declaration.id.name);
        }
        const assigns = [...exported]
          .map((name) => `${EXPORTS_HELPER}[${JSON.stringify(name)}] = ${name};`)
          .join(" ");
        if (assigns) s.appendRight(end, ` ${assigns}`);
      } else {
        const assigns = node.specifiers
          .map((spec) => {
            const local = getExportedName(spec.local);
            const exported = getExportedName(spec.exported);
            return `${EXPORTS_HELPER}[${JSON.stringify(exported)}] = ${local};`;
          })
          .join(" ");
        s.overwrite(start, end, assigns);
      }
      return;
    }
    case "ExportDefaultDeclaration": {
      if (!allowExports) {
        throw new PtcParseError("import/export statements are not allowed in run_code");
      }
      if (!isTopLevel) {
        throw new PtcParseError("export declarations must be at top level");
      }
      const start = (node as AstNode).start;
      const decl = node.declaration as AstNode;
      if (typeof start !== "number" || typeof decl.start !== "number" || typeof decl.end !== "number") {
        return;
      }
      if (
        (node.declaration.type === "FunctionDeclaration" ||
          node.declaration.type === "ClassDeclaration") &&
        node.declaration.id
      ) {
        s.remove(start, decl.start);
        walkNode(decl, s, scope, reserved, true, allowExports);
        s.appendRight((node as AstNode).end ?? decl.end, ` ${EXPORTS_HELPER}.default = ${node.declaration.id.name};`);
      } else {
        s.overwrite(start, decl.start, `${EXPORTS_HELPER}.default = (`);
        walkNode(decl, s, scope, reserved, false, allowExports);
        s.appendRight(decl.end, ")");
      }
      return;
    }
    case "ReturnStatement":
      if (isTopLevel) {
        throw new PtcParseError("Top-level return is not allowed; use inspect(...) to output values");
      }
      if (node.argument) walkNode(node.argument as AstNode, s, scope, reserved, false, allowExports);
      return;
    case "Identifier":
      if (node.name === STEP_HELPER || (allowExports && node.name === EXPORTS_HELPER)) {
        throw new PtcParseError(`Identifier '${node.name}' is reserved`);
      }
      return;
  }

  if (node.type === "Program") {
    const topDeclared = new Set<string>();
    collectDeclaredNames(node.body as ESTree.Statement[], topDeclared, false);
    for (const name of topDeclared) {
      if (isReserved(name, reserved, allowExports)) {
        throw new PtcParseError(`Cannot redeclare reserved global '${name}'`);
      }
    }
    const nextScope = new Set([...scope, ...topDeclared]);
    for (const stmt of node.body) {
      walkNode(stmt as AstNode, s, nextScope, reserved, true, allowExports);
    }
    return;
  }

  if (node.type === "BlockStatement") {
    const blockDeclared = new Set<string>();
    collectDeclaredNames(node.body, blockDeclared, false);
    const nextScope = new Set([...scope, ...blockDeclared]);
    for (const stmt of node.body) {
      walkNode(stmt as AstNode, s, nextScope, reserved, isTopLevel, allowExports);
    }
    return;
  }

  if (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  ) {
    const fnScope = new Set(scope);
    for (const param of node.params) {
      collectPatternNames(param, fnScope);
    }
    if (node.type !== "ArrowFunctionExpression" && node.id) {
      fnScope.add(node.id.name);
    }
    for (const param of node.params) {
      walkNode(param as AstNode, s, fnScope, reserved, false, allowExports);
    }
    if (node.body.type === "BlockStatement") {
      const varDeclared = new Set<string>();
      collectDeclaredNames(node.body.body, varDeclared, false);
      for (const n of varDeclared) fnScope.add(n);
      if (typeof node.body.start === "number") {
        s.appendRight(node.body.start + 1, `${STEP_HELPER}();`);
      }
      for (const stmt of node.body.body) {
        walkNode(stmt as AstNode, s, fnScope, reserved, false, allowExports);
      }
    } else {
      const body = node.body as AstNode;
      if (typeof body.start === "number" && typeof body.end === "number") {
        // Wrap with a comma expression rather than a block so parenthesized bodies like `r => ({ a: 1 })` stay valid.
        s.appendLeft(body.start, `(${STEP_HELPER}(), (`);
        s.appendRight(body.end, `))`);
      }
      walkNode(body, s, fnScope, reserved, false, allowExports);
    }
    return;
  }

  if (
    node.type === "WhileStatement" ||
    node.type === "DoWhileStatement" ||
    node.type === "ForStatement" ||
    node.type === "ForInStatement" ||
    node.type === "ForOfStatement"
  ) {
    const body = node.body as AstNode;
    if (body.type === "BlockStatement" && typeof body.start === "number") {
      s.appendRight(body.start + 1, `${STEP_HELPER}();`);
    } else if (typeof body.start === "number" && typeof body.end === "number") {
      s.appendLeft(body.start, `{${STEP_HELPER}();`);
      s.appendRight(body.end, `}`);
    }
  }

  if (node.type === "AssignmentExpression") {
    checkAssignTarget(node.left, scope, reserved, allowExports);
  } else if (node.type === "UpdateExpression") {
    checkAssignTarget(node.argument, scope, reserved, allowExports);
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && "type" in item) {
          walkNode(item as AstNode, s, scope, reserved, isTopLevel, allowExports);
        }
      }
    } else if (value && typeof value === "object" && "type" in value) {
      walkNode(value as AstNode, s, scope, reserved, isTopLevel, allowExports);
    }
  }
}

export function instrumentPtcCode(
  source: string,
  namespaceNames: readonly string[],
): string {
  let ast: ESTree.Program;
  try {
    ast = parseModule(source, { ranges: true, next: true });
  } catch (error) {
    throw new PtcParseError(error instanceof Error ? error.message : String(error));
  }

  const reserved = new Set([...ALWAYS_RESERVED_GLOBALS, ...namespaceNames]);
  const s = new MagicString(source);
  walkNode(ast as AstNode, s, new Set(), reserved, true, false);
  return `(async () => {\n"use strict";\n${s.toString()}\n})()`;
}

export function instrumentPtcModule(
  source: string,
  namespaceNames: readonly string[],
): string {
  let ast: ESTree.Program;
  try {
    ast = parseModule(source, { ranges: true, next: true });
  } catch (error) {
    throw new PtcParseError(error instanceof Error ? error.message : String(error));
  }

  const reserved = new Set([...ALWAYS_RESERVED_GLOBALS, ...namespaceNames]);
  const s = new MagicString(source);
  walkNode(ast as AstNode, s, new Set(), reserved, true, true);
  return `(async function(${EXPORTS_HELPER}) {\n"use strict";\n${s.toString()}\nreturn ${EXPORTS_HELPER};\n})`;
}
