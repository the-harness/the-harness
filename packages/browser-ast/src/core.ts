import { analyzeScopes, type Scope } from './scope.ts';
import {
  canPruneComputedMember,
  getStaticStringValue,
  SENSITIVE_PROPS,
  ALL_SENSITIVE_PROPS,
} from './prune.ts';
import type {
  EstreeNode,
  RewriteJsResult,
  RewriteJsStats,
  RewriteMode,
} from './types.ts';

export const SUPPORTED_MODES: readonly RewriteMode[] = ['inline-ic', 'static-only', 'helper-fn'];

const perfNow = (): number =>
  typeof globalThis.performance !== 'undefined' && typeof globalThis.performance.now === 'function'
    ? globalThis.performance.now()
    : Date.now();

interface Edit {
  start: number;
  end: number;
  text: string;
  kind: 0 | 1 | 2; // 0 = prepend, 1 = replace, 2 = append
}

interface TempFrame {
  depth: number;
  maxDepth: number;
}

type MemberClassification =
  | { kind: 'none' }
  | { kind: 'static'; prop: string }
  | { kind: 'is-trusted' }
  | { kind: 'computed' }
  | { kind: 'import-meta-url' };

export interface RewriteAstParams {
  readonly ast: EstreeNode;
  readonly isModule: boolean;
  readonly parseMs?: number;
  readonly mode?: RewriteMode;
  readonly rewriteSpecifier?: (specifier: string) => string;
}

export function rewriteAST(code: string, params: RewriteAstParams): RewriteJsResult {
  const { ast, isModule, parseMs = 0, rewriteSpecifier } = params;
  const mode: RewriteMode = params.mode ?? 'inline-ic';

  if (!SUPPORTED_MODES.includes(mode)) {
    throw new Error(`Unsupported mode: ${mode}. Expected one of: ${SUPPORTED_MODES.join(', ')}`);
  }

  const tTransform0 = perfNow();
  const scopes = analyzeScopes(ast, isModule);
  const rootScope = scopes.get(ast)!;

  const stats: RewriteJsStats = {
    totalMemberExpr: 0,
    rewrittenStatic: 0,
    prunedComputed: 0,
    rewrittenComputed: 0,
    parseMs,
    transformMs: 0,
  };

  const rootEdits: Edit[] = [];
  const editStack: Edit[][] = [rootEdits];
  const ID_CHAR_RE = /[A-Za-z0-9_$]/;

  function emitReplace(start: number, end: number, text: string): void {
    let out = text;
    if (
      start > 0 &&
      out.length > 0 &&
      ID_CHAR_RE.test(out[0]!) &&
      ID_CHAR_RE.test(code[start - 1]!)
    ) {
      out = ' ' + out;
    }
    editStack[editStack.length - 1]!.push({ start, end, text: out, kind: 1 });
  }

  function emitPrepend(pos: number, text: string): void {
    editStack[editStack.length - 1]!.push({ start: pos, end: pos, text, kind: 0 });
  }

  function emitAppend(pos: number, text: string): void {
    editStack[editStack.length - 1]!.push({ start: pos, end: pos, text, kind: 2 });
  }

  const tempFrames: TempFrame[] = [];

  function currentTempFrame(): TempFrame {
    return tempFrames[tempFrames.length - 1]!;
  }

  function allocTemp(): string {
    const frame = currentTempFrame();
    const name = `$o${frame.depth}`;
    frame.depth++;
    if (frame.depth > frame.maxDepth) {
      frame.maxDepth = frame.depth;
    }
    return name;
  }

  function releaseTemp(): void {
    currentTempFrame().depth--;
  }

  function formatTempDecl(maxDepth: number): string {
    const vars: string[] = [];
    for (let i = 0; i < maxDepth; i++) vars.push(`$o${i}`);
    return `var ${vars.join(',')};`;
  }

  function renderNode(
    node: EstreeNode,
    scope: Scope,
    inFunction: boolean,
    parent: EstreeNode | null,
  ): string {
    const localEdits: Edit[] = [];
    editStack.push(localEdits);
    visit(node, scope, inFunction, parent);
    editStack.pop();
    const out =
      localEdits.length === 0
        ? code.slice(node.start, node.end)
        : applyEdits(code, node.start, node.end, localEdits);
    if (node.type === 'SequenceExpression') {
      return `(${out})`;
    }
    return out;
  }

  function classifyMember(
    node: EstreeNode,
    scope: Scope,
    inFunction: boolean,
    countStats = true,
  ): MemberClassification {
    if (countStats) {
      stats.totalMemberExpr++;
    }

    const obj = node.object as EstreeNode;
    const prop = node.property as EstreeNode;
    const computed = Boolean(node.computed);

    if (
      obj.type === 'MetaProperty' &&
      (obj.meta as EstreeNode).name === 'import' &&
      (obj.property as EstreeNode).name === 'meta'
    ) {
      const staticName = computed
        ? getStaticStringValue(prop)
        : prop.type === 'Identifier'
          ? (prop.name as string)
          : null;
      if (staticName === 'url') {
        return { kind: 'import-meta-url' };
      }
      return { kind: 'none' };
    }

    if (obj.type === 'Super') {
      if (computed && countStats && mode !== 'static-only') {
        stats.prunedComputed++;
      }
      return { kind: 'none' };
    }

    if (!computed) {
      if (prop.type === 'Identifier') {
        const name = prop.name as string;
        if (SENSITIVE_PROPS.has(name)) {
          return { kind: 'static', prop: name };
        }
        if (name === 'isTrusted') {
          return { kind: 'is-trusted' };
        }
      }
      return { kind: 'none' };
    }

    const staticKey = getStaticStringValue(prop);
    if (staticKey !== null) {
      if (SENSITIVE_PROPS.has(staticKey)) {
        return { kind: 'static', prop: staticKey };
      }
      if (staticKey === 'isTrusted') {
        return { kind: 'is-trusted' };
      }
    }

    if (mode === 'static-only') {
      return { kind: 'none' };
    }

    if (mode === 'inline-ic') {
      if (canPruneComputedMember(node, scope, inFunction)) {
        if (countStats) stats.prunedComputed++;
        return { kind: 'none' };
      }
      return { kind: 'computed' };
    }

    return { kind: 'computed' };
  }

  function recordRewriteStat(cls: MemberClassification): void {
    if (cls.kind === 'static' || cls.kind === 'import-meta-url' || cls.kind === 'is-trusted') {
      stats.rewrittenStatic++;
    } else if (cls.kind === 'computed') {
      stats.rewrittenComputed++;
    }
  }

  function isSimpleObj(node: EstreeNode): boolean {
    return node.type === 'Identifier' || node.type === 'ThisExpression';
  }

  function windowCheck(
    varExpr: string,
    cls: MemberClassification,
    includeSynthetic = false,
  ): string {
    if (cls.kind === 'static' && cls.prop === 'top') {
      return `${varExpr}===__W`;
    }
    if (includeSynthetic && cls.kind === 'computed') {
      return `${varExpr}===__W||${varExpr}===__D||($se&&$se.has(${varExpr}))`;
    }
    return `${varExpr}===__W||${varExpr}===__D`;
  }

  function buildMemberRead(
    node: EstreeNode,
    cls: MemberClassification,
    scope: Scope,
    inFunction: boolean,
    objOverride?: string,
    objOverrideIsSimple = false,
  ): string {
    if (cls.kind === 'import-meta-url') {
      return `__rwImportMetaUrl(${code.slice(node.start, node.end)})`;
    }

    const objNode = node.object as EstreeNode;
    const propNode = node.property as EstreeNode;
    const optional = Boolean(node.optional);
    const computed = Boolean(node.computed);

    if (cls.kind === 'is-trusted') {
      const isSimple = objOverride !== undefined ? objOverrideIsSimple : isSimpleObj(objNode);
      if (optional) {
        if (isSimple) {
          const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
          return `(${objStr}==null?void 0:$it(${objStr}))`;
        }
        const tmp = allocTemp();
        const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
        releaseTemp();
        return `((${tmp}=${objStr})==null?void 0:$it(${tmp}))`;
      }
      const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
      return `$it(${objStr})`;
    }

    const opt = optional ? '?.' : '';

    if (mode === 'helper-fn' && cls.kind === 'computed') {
      const isSimple = objOverride !== undefined ? objOverrideIsSimple : isSimpleObj(objNode);
      if (optional) {
        if (isSimple) {
          const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
          const keyStr = renderNode(propNode, scope, inFunction, node);
          return `(${objStr}==null?void 0:$get(${objStr},${keyStr}))`;
        }
        const tmp = allocTemp();
        const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
        const keyStr = renderNode(propNode, scope, inFunction, node);
        releaseTemp();
        return `((${tmp}=${objStr})==null?void 0:$get(${tmp},${keyStr}))`;
      }
      const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
      const keyStr = renderNode(propNode, scope, inFunction, node);
      return `$get(${objStr},${keyStr})`;
    }

    const isStatic = cls.kind === 'static';
    const propLit = isStatic ? JSON.stringify(cls.prop) : null;
    const isSimple = objOverride !== undefined ? objOverrideIsSimple : isSimpleObj(objNode);

    if (isSimple) {
      const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
      const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, node);
      const access = isStatic
        ? computed
          ? `${objStr}${opt}[${propLit}]`
          : `${objStr}${opt || '.'}${cls.prop}`
        : `${objStr}${opt}[${keyStr}]`;
      return `(${windowCheck(objStr, cls, true)}?$gw(${objStr},${keyStr}):${access})`;
    }

    const tmp = allocTemp();
    const objStr = objOverride ?? renderNode(objNode, scope, inFunction, node);
    const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, node);
    releaseTemp();

    const check =
      cls.kind === 'static' && cls.prop === 'top'
        ? `(${tmp}=${objStr})===__W`
        : cls.kind === 'computed'
          ? `(${tmp}=${objStr})===__W||${tmp}===__D||($se&&$se.has(${tmp}))`
          : `(${tmp}=${objStr})===__W||${tmp}===__D`;
    const access = isStatic
      ? computed
        ? `${tmp}${opt}[${propLit}]`
        : `${tmp}${opt || '.'}${cls.prop}`
      : `${tmp}${opt}[${keyStr}]`;
    return `(${check}?$gw(${tmp},${keyStr}):${access})`;
  }

  function buildMemberCall(
    callNode: EstreeNode,
    memberNode: EstreeNode,
    cls: MemberClassification,
    scope: Scope,
    inFunction: boolean,
    objOverride?: string,
    objOverrideIsSimple = false,
  ): string {
    const argsStr = (callNode.arguments as EstreeNode[])
      .map((a) => renderNode(a, scope, inFunction, callNode))
      .join(',');
    const callOpt = callNode.optional ? '?.' : '';
    const memOpt = memberNode.optional ? '?.' : '';
    const objNode = memberNode.object as EstreeNode;
    const propNode = memberNode.property as EstreeNode;
    const computed = Boolean(memberNode.computed);

    if (mode === 'helper-fn' && cls.kind === 'computed') {
      const objStr = objOverride ?? renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = renderNode(propNode, scope, inFunction, memberNode);
      const callArgs = argsStr ? `${objStr},${keyStr},${argsStr}` : `${objStr},${keyStr}`;
      return callNode.optional || memberNode.optional
        ? `$callOpt(${callArgs})`
        : `$call(${callArgs})`;
    }

    const isStatic = cls.kind === 'static';
    const propLit = isStatic ? JSON.stringify(cls.prop) : null;
    const isSimple = objOverride !== undefined ? objOverrideIsSimple : isSimpleObj(objNode);

    if (isSimple) {
      const objStr = objOverride ?? renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
      const trueCall = argsStr
        ? `$gw(${objStr},${keyStr})${callOpt || '.'}call(${objStr},${argsStr})`
        : `$gw(${objStr},${keyStr})${callOpt || '.'}call(${objStr})`;
      const falseAccess = isStatic
        ? computed
          ? `${objStr}${memOpt}[${propLit}]`
          : `${objStr}${memOpt || '.'}${cls.prop}`
        : `${objStr}${memOpt}[${keyStr}]`;
      return `(${windowCheck(objStr, cls)}?${trueCall}:${falseAccess}${callOpt}(${argsStr}))`;
    }

    const tmp = allocTemp();
    const objStr = objOverride ?? renderNode(objNode, scope, inFunction, memberNode);
    const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
    releaseTemp();

    const check =
      cls.kind === 'static' && cls.prop === 'top'
        ? `(${tmp}=${objStr})===__W`
        : `(${tmp}=${objStr})===__W||${tmp}===__D`;
    const trueCall = argsStr
      ? `$gw(${tmp},${keyStr})${callOpt || '.'}call(${tmp},${argsStr})`
      : `$gw(${tmp},${keyStr})${callOpt || '.'}call(${tmp})`;
    const falseAccess = isStatic
      ? computed
        ? `${tmp}${memOpt}[${propLit}]`
        : `${tmp}${memOpt || '.'}${cls.prop}`
      : `${tmp}${memOpt}[${keyStr}]`;
    return `(${check}?${trueCall}:${falseAccess}${callOpt}(${argsStr}))`;
  }

  function buildMemberAssign(
    assignNode: EstreeNode,
    memberNode: EstreeNode,
    cls: MemberClassification,
    scope: Scope,
    inFunction: boolean,
  ): string {
    const op = assignNode.operator as string;
    const isStatic = cls.kind === 'static';
    const propLit = isStatic ? JSON.stringify(cls.prop) : null;
    const objNode = memberNode.object as EstreeNode;
    const propNode = memberNode.property as EstreeNode;
    const computed = Boolean(memberNode.computed);
    const rightNode = assignNode.right as EstreeNode;

    if (mode === 'helper-fn' && cls.kind === 'computed') {
      const objStr = renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = renderNode(propNode, scope, inFunction, memberNode);
      const valStr = renderNode(rightNode, scope, inFunction, assignNode);
      if (op === '=') {
        return `$set(${objStr},${keyStr},${valStr})`;
      }
      if (op === '||=' || op === '&&=' || op === '??=') {
        const logOp = op.slice(0, 2);
        const tmpO = allocTemp();
        const tmpK = allocTemp();
        releaseTemp();
        releaseTemp();
        return `(${tmpO}=${objStr},${tmpK}=${keyStr},$get(${tmpO},${tmpK})${logOp}$set(${tmpO},${tmpK},${valStr}))`;
      }
      return `$setOp(${objStr},${keyStr},${JSON.stringify(op)},${valStr})`;
    }

    if (isSimpleObj(objNode)) {
      const objStr = renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
      const valStr = renderNode(rightNode, scope, inFunction, assignNode);
      const falseAccess = isStatic
        ? computed
          ? `${objStr}[${propLit}]`
          : `${objStr}.${cls.prop}`
        : `${objStr}[${keyStr}]`;

      let trueExpr: string;
      if (op === '=') {
        trueExpr = `$sw(${objStr},${keyStr},${valStr})`;
      } else if (op === '||=' || op === '&&=' || op === '??=') {
        const logOp = op.slice(0, 2);
        trueExpr = `$gw(${objStr},${keyStr})${logOp}$sw(${objStr},${keyStr},${valStr})`;
      } else {
        trueExpr = `$swOp(${objStr},${keyStr},${JSON.stringify(op)},${valStr})`;
      }
      return `(${windowCheck(objStr, cls)}?${trueExpr}:${falseAccess}${op}${valStr})`;
    }

    const tmp = allocTemp();
    const objStr = renderNode(objNode, scope, inFunction, memberNode);
    const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
    const valStr = renderNode(rightNode, scope, inFunction, assignNode);
    releaseTemp();

    const check =
      cls.kind === 'static' && cls.prop === 'top'
        ? `(${tmp}=${objStr})===__W`
        : `(${tmp}=${objStr})===__W||${tmp}===__D`;
    const falseAccess = isStatic
      ? computed
        ? `${tmp}[${propLit}]`
        : `${tmp}.${cls.prop}`
      : `${tmp}[${keyStr}]`;

    let trueExpr: string;
    if (op === '=') {
      trueExpr = `$sw(${tmp},${keyStr},${valStr})`;
    } else if (op === '||=' || op === '&&=' || op === '??=') {
      const logOp = op.slice(0, 2);
      trueExpr = `$gw(${tmp},${keyStr})${logOp}$sw(${tmp},${keyStr},${valStr})`;
    } else {
      trueExpr = `$swOp(${tmp},${keyStr},${JSON.stringify(op)},${valStr})`;
    }
    return `(${check}?${trueExpr}:${falseAccess}${op}${valStr})`;
  }

  function buildMemberDelete(
    memberNode: EstreeNode,
    cls: MemberClassification,
    scope: Scope,
    inFunction: boolean,
    objOverride?: string,
    objOverrideIsSimple = false,
  ): string {
    const isStatic = cls.kind === 'static';
    const propLit = isStatic ? JSON.stringify(cls.prop) : null;
    const objNode = memberNode.object as EstreeNode;
    const propNode = memberNode.property as EstreeNode;
    const computed = Boolean(memberNode.computed);

    if (mode === 'helper-fn' && cls.kind === 'computed') {
      const objStr = objOverride ?? renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = renderNode(propNode, scope, inFunction, memberNode);
      return `$del(${objStr},${keyStr})`;
    }

    const isSimple = objOverride !== undefined ? objOverrideIsSimple : isSimpleObj(objNode);

    if (isSimple) {
      const objStr = objOverride ?? renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
      const falseAccess = isStatic
        ? computed
          ? `${objStr}[${propLit}]`
          : `${objStr}.${cls.prop}`
        : `${objStr}[${keyStr}]`;
      return `(${windowCheck(objStr, cls)}?$dw(${objStr},${keyStr}):delete ${falseAccess})`;
    }

    const tmp = allocTemp();
    const objStr = objOverride ?? renderNode(objNode, scope, inFunction, memberNode);
    const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
    releaseTemp();

    const check =
      cls.kind === 'static' && cls.prop === 'top'
        ? `(${tmp}=${objStr})===__W`
        : `(${tmp}=${objStr})===__W||${tmp}===__D`;
    const falseAccess = isStatic
      ? computed
        ? `${tmp}[${propLit}]`
        : `${tmp}.${cls.prop}`
      : `${tmp}[${keyStr}]`;
    return `(${check}?$dw(${tmp},${keyStr}):delete ${falseAccess})`;
  }

  function buildMemberUpdate(
    updNode: EstreeNode,
    memberNode: EstreeNode,
    cls: MemberClassification,
    scope: Scope,
    inFunction: boolean,
  ): string {
    const op = updNode.operator as string;
    const prefix = Boolean(updNode.prefix);
    const isStatic = cls.kind === 'static';
    const propLit = isStatic ? JSON.stringify(cls.prop) : null;
    const objNode = memberNode.object as EstreeNode;
    const propNode = memberNode.property as EstreeNode;
    const computed = Boolean(memberNode.computed);

    if (mode === 'helper-fn' && cls.kind === 'computed') {
      const objStr = renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = renderNode(propNode, scope, inFunction, memberNode);
      return `$upd(${objStr},${keyStr},${JSON.stringify(op)},${prefix})`;
    }

    if (isSimpleObj(objNode)) {
      const objStr = renderNode(objNode, scope, inFunction, memberNode);
      const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
      const falseAccess = isStatic
        ? computed
          ? `${objStr}[${propLit}]`
          : `${objStr}.${cls.prop}`
        : `${objStr}[${keyStr}]`;
      const nativeUpd = prefix ? `${op}${falseAccess}` : `${falseAccess}${op}`;
      return `(${windowCheck(objStr, cls)}?$upd(${objStr},${keyStr},${JSON.stringify(op)},${prefix}):${nativeUpd})`;
    }

    const tmp = allocTemp();
    const objStr = renderNode(objNode, scope, inFunction, memberNode);
    const keyStr = isStatic ? propLit! : renderNode(propNode, scope, inFunction, memberNode);
    releaseTemp();

    const check =
      cls.kind === 'static' && cls.prop === 'top'
        ? `(${tmp}=${objStr})===__W`
        : `(${tmp}=${objStr})===__W||${tmp}===__D`;
    const falseAccess = isStatic
      ? computed
        ? `${tmp}[${propLit}]`
        : `${tmp}.${cls.prop}`
      : `${tmp}[${keyStr}]`;
    const nativeUpd = prefix ? `${op}${falseAccess}` : `${falseAccess}${op}`;
    return `(${check}?$upd(${tmp},${keyStr},${JSON.stringify(op)},${prefix}):${nativeUpd})`;
  }

  function guardStatementStart(
    text: string,
    parent: EstreeNode | null,
    node: EstreeNode,
  ): string {
    if (
      parent &&
      parent.type === 'ExpressionStatement' &&
      node.start === parent.start &&
      text.startsWith('(')
    ) {
      return `0,${text}`;
    }
    return text;
  }

  function handleChainExpression(
    chainNode: EstreeNode,
    scope: Scope,
    inFunction: boolean,
    parent: EstreeNode | null,
    deleteUnaryNode: EstreeNode | null = null,
  ): void {
    const isDelete = deleteUnaryNode !== null;
    const replaceTarget = isDelete ? deleteUnaryNode : chainNode;
    const shortCircuitVal = isDelete ? 'true' : 'void 0';

    const steps: EstreeNode[] = [];
    let cur: EstreeNode | undefined = chainNode.expression as EstreeNode;
    while (cur && (cur.type === 'MemberExpression' || cur.type === 'CallExpression')) {
      steps.push(cur);
      cur = (cur.type === 'MemberExpression' ? cur.object : cur.callee) as EstreeNode;
    }
    steps.reverse();
    const base = cur!;

    let hasRewrittenStep = false;
    for (let i = 0; i < steps.length; i++) {
      if (steps[i]!.type === 'MemberExpression') {
        const c = classifyMember(steps[i]!, scope, inFunction, false);
        if (c.kind !== 'none') {
          hasRewrittenStep = true;
          break;
        }
      }
    }

    if (!hasRewrittenStep) {
      visit(chainNode.expression as EstreeNode, scope, inFunction, chainNode);
      return;
    }

    function buildChainFrom(
      baseExprStr: string,
      baseNode: EstreeNode | null,
      idx: number,
    ): string {
      let expr = baseExprStr;
      let curNode = baseNode;

      for (let i = idx; i < steps.length; i++) {
        const step = steps[i]!;
        const isFinalDeleteMember =
          isDelete && i === steps.length - 1 && step.type === 'MemberExpression';

        const nextStep = i + 1 < steps.length ? steps[i + 1]! : null;
        const isCallOnMember =
          step.type === 'MemberExpression' &&
          nextStep !== null &&
          nextStep.type === 'CallExpression';

        if (step.optional) {
          let hasLaterRewrite = false;
          for (let j = i; j < steps.length; j++) {
            if (steps[j]!.type === 'MemberExpression') {
              const c = classifyMember(steps[j]!, scope, inFunction, false);
              if (c.kind !== 'none') {
                hasLaterRewrite = true;
                break;
              }
            }
          }

          if (hasLaterRewrite) {
            const useSimple = Boolean(curNode && isSimpleObj(curNode));
            let varName: string;
            let prefixCheck: string;
            if (useSimple) {
              varName = expr;
              prefixCheck = `${varName}==null`;
            } else {
              varName = allocTemp();
              prefixCheck = `(${varName}=${expr})==null`;
            }

            let rest: string;
            if (step.type === 'MemberExpression') {
              const cls = classifyMember(step, scope, inFunction, true);
              if (cls.kind !== 'none') {
                recordRewriteStat(cls);
                if (isFinalDeleteMember) {
                  const nonOptMember: EstreeNode = { ...step, optional: false };
                  rest = buildMemberDelete(
                    nonOptMember,
                    cls,
                    scope,
                    inFunction,
                    varName,
                    true,
                  );
                } else if (isCallOnMember) {
                  const nonOptMember: EstreeNode = { ...step, optional: false };
                  const callRes = buildMemberCall(
                    nextStep,
                    nonOptMember,
                    cls,
                    scope,
                    inFunction,
                    varName,
                    true,
                  );
                  rest = buildChainFrom(callRes, null, i + 2);
                } else {
                  const nonOptMember: EstreeNode = { ...step, optional: false };
                  const readRes = buildMemberRead(
                    nonOptMember,
                    cls,
                    scope,
                    inFunction,
                    varName,
                    true,
                  );
                  rest = buildChainFrom(readRes, null, i + 1);
                }
              } else {
                const propNode = step.property as EstreeNode;
                const propStr = step.computed
                  ? `[${renderNode(propNode, scope, inFunction, step)}]`
                  : `.${code.slice(propNode.start, propNode.end)}`;
                if (isFinalDeleteMember) {
                  rest = `delete ${varName}${propStr}`;
                } else {
                  rest = buildChainFrom(`${varName}${propStr}`, null, i + 1);
                }
              }
            } else {
              const argsStr = (step.arguments as EstreeNode[])
                .map((a) => renderNode(a, scope, inFunction, step))
                .join(',');
              rest = buildChainFrom(`${varName}(${argsStr})`, null, i + 1);
            }

            if (!useSimple) releaseTemp();
            return `(${prefixCheck}?${shortCircuitVal}:${rest})`;
          }
        }

        if (step.type === 'MemberExpression') {
          const cls = classifyMember(step, scope, inFunction, true);
          if (cls.kind !== 'none') {
            recordRewriteStat(cls);
            if (isFinalDeleteMember) {
              return buildMemberDelete(
                step,
                cls,
                scope,
                inFunction,
                expr,
                Boolean(curNode && isSimpleObj(curNode)),
              );
            } else if (isCallOnMember) {
              expr = buildMemberCall(
                nextStep,
                step,
                cls,
                scope,
                inFunction,
                expr,
                Boolean(curNode && isSimpleObj(curNode)),
              );
              curNode = null;
              i++;
              continue;
            } else {
              expr = buildMemberRead(
                step,
                cls,
                scope,
                inFunction,
                expr,
                Boolean(curNode && isSimpleObj(curNode)),
              );
              curNode = null;
              continue;
            }
          } else {
            const opt = step.optional ? '?.' : '';
            const propNode = step.property as EstreeNode;
            const propStr = step.computed
              ? `${opt}[${renderNode(propNode, scope, inFunction, step)}]`
              : `${opt || '.'}${code.slice(propNode.start, propNode.end)}`;
            if (isFinalDeleteMember) {
              return `delete ${expr}${propStr}`;
            }
            expr = `${expr}${propStr}`;
            curNode = null;
          }
        } else if (step.type === 'CallExpression') {
          const opt = step.optional ? '?.' : '';
          const argsStr = (step.arguments as EstreeNode[])
            .map((a) => renderNode(a, scope, inFunction, step))
            .join(',');
          expr = `${expr}${opt}(${argsStr})`;
          curNode = null;
        }
      }

      return expr;
    }

    let baseStr = renderNode(base, scope, inFunction, steps[0]!);
    if (
      base.type !== 'Identifier' &&
      base.type !== 'ThisExpression' &&
      base.type !== 'Super' &&
      base.type !== 'Literal' &&
      base.type !== 'ArrayExpression' &&
      base.type !== 'TemplateLiteral' &&
      base.type !== 'MetaProperty' &&
      base.type !== 'CallExpression' &&
      base.type !== 'MemberExpression'
    ) {
      baseStr = `(${baseStr})`;
    }
    const result = buildChainFrom(baseStr, base, 0);
    emitReplace(
      replaceTarget.start,
      replaceTarget.end,
      guardStatementStart(result, parent, replaceTarget),
    );
  }

  function patternNeedsDestructWrap(
    pattern: EstreeNode | null | undefined,
    scope: Scope,
    inFunction: boolean,
  ): 0 | 1 | 2 {
    // 0 = none, 1 = shallow ($wd(x)), 2 = deep ($wd(x, 1)) for nested patterns
    if (!pattern) return 0;
    if (pattern.type === 'AssignmentPattern') {
      return patternNeedsDestructWrap(pattern.left as EstreeNode, scope, inFunction);
    }
    if (pattern.type === 'RestElement') {
      return patternNeedsDestructWrap(pattern.argument as EstreeNode, scope, inFunction);
    }
    if (pattern.type === 'ArrayPattern') {
      const elements = pattern.elements as Array<EstreeNode | null>;
      for (let i = 0; i < elements.length; i++) {
        if (elements[i] && patternNeedsDestructWrap(elements[i], scope, inFunction) > 0) {
          return 2;
        }
      }
      return 0;
    }
    if (pattern.type !== 'ObjectPattern') return 0;
    let level: 0 | 1 | 2 = 0;
    const props = pattern.properties as EstreeNode[];
    for (let i = 0; i < props.length; i++) {
      const prop = props[i]!;
      if (prop.type === 'RestElement') {
        if (patternNeedsDestructWrap(prop.argument as EstreeNode, scope, inFunction) > 0) {
          return 2;
        }
        continue;
      }
      const key = prop.key as EstreeNode;
      if (!prop.computed) {
        if (key.type === 'Identifier' && ALL_SENSITIVE_PROPS.has(key.name as string)) {
          if (level < 1) level = 1;
        } else if (key.type === 'Literal' && ALL_SENSITIVE_PROPS.has(String(key.value))) {
          if (level < 1) level = 1;
        }
      } else {
        const staticKey = getStaticStringValue(key);
        if (staticKey !== null && ALL_SENSITIVE_PROPS.has(staticKey)) {
          if (level < 1) level = 1;
        } else if (mode !== 'static-only') {
          if (mode === 'helper-fn') {
            if (level < 1) level = 1;
          } else {
            const syntheticMember: EstreeNode = {
              type: 'MemberExpression',
              start: 0,
              end: 0,
              object: { type: 'Identifier', start: 0, end: 0, name: '__x' },
              property: key,
              computed: true,
            };
            if (!canPruneComputedMember(syntheticMember, scope, inFunction)) {
              if (level < 1) level = 1;
            }
          }
        }
      }
      if (patternNeedsDestructWrap(prop.value as EstreeNode, scope, inFunction) > 0) {
        return 2;
      }
    }
    return level;
  }

  function wrapDestructRhs(rhs: string, level: 0 | 1 | 2): string {
    return level === 2 ? `$wd(${rhs},1)` : `$wd(${rhs})`;
  }

  function rewriteSensitiveParams(
    params: EstreeNode[],
    fnScope: Scope,
    inFunction: boolean,
  ): string {
    const decls: string[] = [];
    for (let i = 0; i < params.length; i++) {
      const param = params[i]!;
      const level = patternNeedsDestructWrap(param, fnScope, inFunction);
      if (level === 0) {
        visitPattern(param, fnScope, inFunction);
        continue;
      }
      stats.rewrittenStatic++;
      const tmpParam = `$p${i}`;
      if (param.type === 'AssignmentPattern') {
        const left = param.left as EstreeNode;
        const right = param.right as EstreeNode;
        const leftSrc = renderPattern(left, fnScope, inFunction);
        const rightSrc = renderNode(right, fnScope, inFunction, param);
        emitReplace(param.start, param.end, `${tmpParam}=${rightSrc}`);
        decls.push(`let ${leftSrc}=${wrapDestructRhs(tmpParam, level)};`);
      } else {
        const patSrc = renderPattern(param, fnScope, inFunction);
        emitReplace(param.start, param.end, tmpParam);
        decls.push(`let ${patSrc}=${wrapDestructRhs(tmpParam, level)};`);
      }
    }
    return decls.join('');
  }

  function renderPattern(pattern: EstreeNode, scope: Scope, inFunction: boolean): string {
    const localEdits: Edit[] = [];
    editStack.push(localEdits);
    visitPattern(pattern, scope, inFunction);
    editStack.pop();
    return localEdits.length === 0
      ? code.slice(pattern.start, pattern.end)
      : applyEdits(code, pattern.start, pattern.end, localEdits);
  }

  function findArrowToken(from: number, limit: number): number {
    let i = from;
    while (i < limit - 1) {
      const ch = code[i]!;
      const next = code[i + 1]!;
      if (ch === '/' && next === '/') {
        const nl = code.indexOf('\n', i + 2);
        if (nl === -1 || nl >= limit) return -1;
        i = nl + 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        const close = code.indexOf('*/', i + 2);
        if (close === -1 || close >= limit) return -1;
        i = close + 2;
        continue;
      }
      if (ch === '=' && next === '>') {
        return i;
      }
      i++;
    }
    return code.indexOf('=>', from);
  }

  function visitPattern(
    pattern: EstreeNode | null | undefined,
    scope: Scope,
    inFunction: boolean,
  ): void {
    if (!pattern) return;
    switch (pattern.type) {
      case 'Identifier':
        return;
      case 'AssignmentPattern': {
        const left = pattern.left as EstreeNode;
        const right = pattern.right as EstreeNode;
        visitPattern(left, scope, inFunction);
        const level = patternNeedsDestructWrap(left, scope, inFunction);
        if (level > 0) {
          stats.rewrittenStatic++;
          const rhs = renderNode(right, scope, inFunction, pattern);
          emitReplace(right.start, right.end, wrapDestructRhs(rhs, level));
        } else {
          visit(right, scope, inFunction, pattern);
        }
        return;
      }
      case 'RestElement':
        visitPattern(pattern.argument as EstreeNode, scope, inFunction);
        return;
      case 'ArrayPattern': {
        const elements = pattern.elements as Array<EstreeNode | null>;
        for (let i = 0; i < elements.length; i++) {
          if (elements[i]) visitPattern(elements[i], scope, inFunction);
        }
        return;
      }
      case 'ObjectPattern': {
        const props = pattern.properties as EstreeNode[];
        for (let i = 0; i < props.length; i++) {
          const prop = props[i]!;
          if (prop.type === 'RestElement') {
            visitPattern(prop.argument as EstreeNode, scope, inFunction);
          } else {
            if (prop.computed) {
              visit(prop.key as EstreeNode, scope, inFunction, prop);
            }
            visitPattern(prop.value as EstreeNode, scope, inFunction);
          }
        }
        return;
      }
      case 'MemberExpression':
        stats.totalMemberExpr++;
        if (pattern.computed && mode !== 'static-only') {
          stats.prunedComputed++;
        }
        visit(pattern.object as EstreeNode, scope, inFunction, pattern);
        if (pattern.computed) {
          visit(pattern.property as EstreeNode, scope, inFunction, pattern);
        }
        return;
    }
  }

  function findDirectiveEnd(
    bodyNodes: EstreeNode[],
    fallbackPos: number,
  ): { pos: number; needsSemi: boolean } {
    let pos = fallbackPos;
    let needsSemi = false;
    for (let i = 0; i < bodyNodes.length; i++) {
      const stmt = bodyNodes[i]!;
      const expr = stmt.expression as EstreeNode | undefined;
      if (
        stmt.type === 'ExpressionStatement' &&
        (stmt.directive !== undefined ||
          (expr?.type === 'Literal' && typeof expr.value === 'string'))
      ) {
        pos = stmt.end;
        needsSemi = code[stmt.end - 1] !== ';';
      } else {
        break;
      }
    }
    return { pos, needsSemi };
  }

  function visit(
    node: EstreeNode | null | undefined,
    scope: Scope,
    inFunction: boolean,
    parent: EstreeNode | null,
  ): void {
    if (!node || typeof node !== 'object') return;

    switch (node.type) {
      case 'Program': {
        const frame: TempFrame = { depth: 0, maxDepth: 0 };
        tempFrames.push(frame);
        const body = node.body as EstreeNode[];
        for (let i = 0; i < body.length; i++) {
          visit(body[i], scope, false, node);
        }
        tempFrames.pop();
        if (frame.maxDepth > 0) {
          let insertPos = code.charCodeAt(0) === 0xfeff ? 1 : 0;
          if (code.startsWith('#!', insertPos)) {
            const nl = code.indexOf('\n', insertPos);
            insertPos = nl === -1 ? code.length : nl + 1;
          }
          const dir = findDirectiveEnd(body, insertPos);
          const semi = dir.needsSemi ? ';' : '';
          const prefix = dir.pos > 0 ? '\n' : '';
          emitPrepend(dir.pos, `${semi}${prefix}${formatTempDecl(frame.maxDepth)}\n`);
        }
        return;
      }

      case 'BlockStatement': {
        const blockScope = scopes.get(node) ?? scope;
        const body = node.body as EstreeNode[];
        for (let i = 0; i < body.length; i++) {
          visit(body[i], blockScope, inFunction, node);
        }
        return;
      }

      case 'StaticBlock': {
        const blockScope = scopes.get(node) ?? scope;
        const frame: TempFrame = { depth: 0, maxDepth: 0 };
        tempFrames.push(frame);
        const body = node.body as EstreeNode[];
        for (let i = 0; i < body.length; i++) {
          visit(body[i], blockScope, true, node);
        }
        tempFrames.pop();
        if (frame.maxDepth > 0) {
          const bracePos = code.indexOf('{', node.start) + 1;
          const dir = findDirectiveEnd(body, bracePos);
          emitPrepend(dir.pos, `${dir.needsSemi ? ';' : ''}${formatTempDecl(frame.maxDepth)}`);
        }
        return;
      }

      case 'FunctionDeclaration':
      case 'FunctionExpression': {
        const fnScope = scopes.get(node) ?? scope;
        const params = node.params as EstreeNode[];
        const paramPrologue = rewriteSensitiveParams(params, fnScope, true);
        const frame: TempFrame = { depth: 0, maxDepth: 0 };
        tempFrames.push(frame);
        const bodyNode = node.body as EstreeNode;
        const bodyScope = scopes.get(bodyNode) ?? fnScope;
        const bodyStmts = bodyNode.body as EstreeNode[];
        for (let i = 0; i < bodyStmts.length; i++) {
          visit(bodyStmts[i], bodyScope, true, bodyNode);
        }
        tempFrames.pop();
        const tempDecl = frame.maxDepth > 0 ? formatTempDecl(frame.maxDepth) : '';
        if (tempDecl || paramPrologue) {
          const dir = findDirectiveEnd(bodyStmts, bodyNode.start + 1);
          emitPrepend(dir.pos, `${dir.needsSemi ? ';' : ''}${tempDecl}${paramPrologue}`);
        }
        return;
      }

      case 'ArrowFunctionExpression': {
        const fnScope = scopes.get(node) ?? scope;
        const params = node.params as EstreeNode[];
        const paramPrologue = rewriteSensitiveParams(params, fnScope, inFunction);
        const frame: TempFrame = { depth: 0, maxDepth: 0 };
        tempFrames.push(frame);
        const bodyNode = node.body as EstreeNode;
        if (bodyNode.type === 'BlockStatement') {
          const bodyScope = scopes.get(bodyNode) ?? fnScope;
          const bodyStmts = bodyNode.body as EstreeNode[];
          for (let i = 0; i < bodyStmts.length; i++) {
            visit(bodyStmts[i], bodyScope, inFunction, bodyNode);
          }
          tempFrames.pop();
          const tempDecl = frame.maxDepth > 0 ? formatTempDecl(frame.maxDepth) : '';
          if (tempDecl || paramPrologue) {
            const dir = findDirectiveEnd(bodyStmts, bodyNode.start + 1);
            emitPrepend(dir.pos, `${dir.needsSemi ? ';' : ''}${tempDecl}${paramPrologue}`);
          }
        } else {
          visit(bodyNode, fnScope, inFunction, node);
          tempFrames.pop();
          const tempDecl = frame.maxDepth > 0 ? formatTempDecl(frame.maxDepth) : '';
          if (tempDecl || paramPrologue) {
            const searchFrom = params.length > 0 ? params[params.length - 1]!.end : node.start;
            const arrowPos = findArrowToken(searchFrom, bodyNode.start);
            emitPrepend(arrowPos + 2, `{${tempDecl}${paramPrologue}return `);
            emitAppend(node.end, ';}');
          }
        }
        return;
      }

      case 'VariableDeclaration': {
        const decls = node.declarations as EstreeNode[];
        for (let i = 0; i < decls.length; i++) {
          const decl = decls[i]!;
          const id = decl.id as EstreeNode;
          const init = decl.init as EstreeNode | null;
          visitPattern(id, scope, inFunction);
          if (init) {
            const level = patternNeedsDestructWrap(id, scope, inFunction);
            if (level > 0) {
              stats.rewrittenStatic++;
              const rhs = renderNode(init, scope, inFunction, decl);
              emitReplace(init.start, init.end, wrapDestructRhs(rhs, level));
            } else {
              visit(init, scope, inFunction, decl);
            }
          }
        }
        return;
      }

      case 'ForStatement': {
        const forScope = scopes.get(node) ?? scope;
        if (node.init) visit(node.init as EstreeNode, forScope, inFunction, node);
        if (node.test) visit(node.test as EstreeNode, forScope, inFunction, node);
        if (node.update) visit(node.update as EstreeNode, forScope, inFunction, node);
        visit(node.body as EstreeNode, forScope, inFunction, node);
        return;
      }

      case 'ForInStatement':
      case 'ForOfStatement': {
        const forScope = scopes.get(node) ?? scope;
        const left = node.left as EstreeNode;
        const right = node.right as EstreeNode;
        let leftPattern: EstreeNode = left;
        if (left.type === 'VariableDeclaration') {
          visit(left, forScope, inFunction, node);
          const decls = left.declarations as EstreeNode[];
          if (decls.length > 0) leftPattern = decls[0]!.id as EstreeNode;
        } else {
          visitPattern(left, forScope, inFunction);
        }
        const level =
          node.type === 'ForOfStatement'
            ? patternNeedsDestructWrap(leftPattern, forScope, inFunction)
            : 0;
        if (level > 0) {
          stats.rewrittenStatic++;
          const rhs = renderNode(right, forScope, inFunction, node);
          emitReplace(right.start, right.end, `$wd(${rhs},1)`);
        } else {
          visit(right, forScope, inFunction, node);
        }
        visit(node.body as EstreeNode, forScope, inFunction, node);
        return;
      }

      case 'CatchClause': {
        const catchScope = scopes.get(node) ?? scope;
        const param = node.param as EstreeNode | null;
        const bodyNode = node.body as EstreeNode;
        if (param) {
          const level = patternNeedsDestructWrap(param, catchScope, inFunction);
          if (level > 0) {
            stats.rewrittenStatic++;
            const patSrc = renderPattern(param, catchScope, inFunction);
            emitReplace(param.start, param.end, '$ce');
            emitPrepend(bodyNode.start + 1, `let ${patSrc}=${wrapDestructRhs('$ce', level)};`);
          } else {
            visitPattern(param, catchScope, inFunction);
          }
        }
        visit(bodyNode, catchScope, inFunction, node);
        return;
      }

      case 'SwitchStatement': {
        visit(node.discriminant as EstreeNode, scope, inFunction, node);
        const switchScope = scopes.get(node) ?? scope;
        const cases = node.cases as EstreeNode[];
        for (let i = 0; i < cases.length; i++) {
          const c = cases[i]!;
          if (c.test) visit(c.test as EstreeNode, switchScope, inFunction, c);
          const consequent = c.consequent as EstreeNode[];
          for (let j = 0; j < consequent.length; j++) {
            visit(consequent[j], switchScope, inFunction, c);
          }
        }
        return;
      }

      case 'ClassDeclaration':
      case 'ClassExpression': {
        if (node.superClass) visit(node.superClass as EstreeNode, scope, inFunction, node);
        const classScope = scopes.get(node) ?? scope;
        visit(node.body as EstreeNode, classScope, inFunction, node);
        return;
      }

      case 'ClassBody': {
        const body = node.body as EstreeNode[];
        for (let i = 0; i < body.length; i++) {
          const item = body[i]!;
          if (item.type === 'StaticBlock') {
            visit(item, scope, inFunction, node);
          } else {
            if (item.computed && item.key) {
              visit(item.key as EstreeNode, scope, inFunction, item);
            }
            if (item.value) {
              visit(item.value as EstreeNode, scope, inFunction, item);
            }
          }
        }
        return;
      }

      case 'ImportDeclaration':
      case 'ExportAllDeclaration': {
        const srcNode = node.source as EstreeNode | null;
        if (
          typeof rewriteSpecifier === 'function' &&
          srcNode &&
          srcNode.type === 'Literal' &&
          typeof srcNode.value === 'string'
        ) {
          const next = rewriteSpecifier(srcNode.value);
          if (typeof next === 'string' && next !== srcNode.value) {
            stats.rewrittenStatic++;
            emitReplace(srcNode.start, srcNode.end, JSON.stringify(next));
          }
        }
        return;
      }

      case 'ExportNamedDeclaration': {
        const srcNode = node.source as EstreeNode | null;
        if (
          typeof rewriteSpecifier === 'function' &&
          srcNode &&
          srcNode.type === 'Literal' &&
          typeof srcNode.value === 'string'
        ) {
          const next = rewriteSpecifier(srcNode.value);
          if (typeof next === 'string' && next !== srcNode.value) {
            stats.rewrittenStatic++;
            emitReplace(srcNode.start, srcNode.end, JSON.stringify(next));
          }
        }
        if (node.declaration) {
          visit(node.declaration as EstreeNode, scope, inFunction, node);
        }
        return;
      }

      case 'WithStatement': {
        stats.rewrittenStatic++;
        const objNode = node.object as EstreeNode;
        const objStr = renderNode(objNode, scope, inFunction, node);
        emitReplace(objNode.start, objNode.end, `$wd(${objStr})`);
        visit(node.body as EstreeNode, scope, inFunction, node);
        return;
      }

      case 'ExportDefaultDeclaration': {
        visit(node.declaration as EstreeNode, scope, inFunction, node);
        return;
      }

      case 'ImportExpression': {
        stats.rewrittenStatic++;
        const srcNode = node.source as EstreeNode;
        const src = renderNode(srcNode, scope, inFunction, node);
        emitReplace(srcNode.start, srcNode.end, `__rwImport(${src})`);
        if (node.options) {
          visit(node.options as EstreeNode, scope, inFunction, node);
        }
        return;
      }

      case 'ChainExpression': {
        handleChainExpression(node, scope, inFunction, parent);
        return;
      }

      case 'CallExpression': {
        const callee = node.callee as EstreeNode;
        const args = node.arguments as EstreeNode[];
        if (
          callee.type === 'Identifier' &&
          callee.name === 'eval' &&
          !node.optional &&
          !scope.has('eval') &&
          args.length > 0
        ) {
          stats.rewrittenStatic++;
          const firstArg = args[0]!;
          if (firstArg.type === 'SpreadElement') {
            const inner = firstArg.argument as EstreeNode;
            const argExpr = renderNode(inner, scope, inFunction, firstArg);
            emitReplace(inner.start, inner.end, `__rwArgs(${argExpr})`);
          } else {
            const arg0 = renderNode(firstArg, scope, inFunction, node);
            emitReplace(firstArg.start, firstArg.end, `__rw(${arg0})`);
          }
          for (let i = 1; i < args.length; i++) {
            visit(args[i], scope, inFunction, node);
          }
          return;
        }

        if (callee.type === 'MemberExpression') {
          const cls = classifyMember(callee, scope, inFunction, true);
          if (cls.kind !== 'none' && cls.kind !== 'import-meta-url' && cls.kind !== 'is-trusted') {
            recordRewriteStat(cls);
            const result = buildMemberCall(node, callee, cls, scope, inFunction);
            emitReplace(node.start, node.end, guardStatementStart(result, parent, node));
            return;
          }
          visit(callee.object as EstreeNode, scope, inFunction, callee);
          if (callee.computed) {
            visit(callee.property as EstreeNode, scope, inFunction, callee);
          }
          for (let i = 0; i < args.length; i++) {
            visit(args[i], scope, inFunction, node);
          }
          return;
        }

        visit(callee, scope, inFunction, node);
        for (let i = 0; i < args.length; i++) {
          visit(args[i], scope, inFunction, node);
        }
        return;
      }

      case 'TaggedTemplateExpression': {
        const tag = node.tag as EstreeNode;
        const quasi = node.quasi as EstreeNode;
        if (tag.type === 'MemberExpression') {
          const cls = classifyMember(tag, scope, inFunction, true);
          if (cls.kind !== 'none' && cls.kind !== 'import-meta-url' && cls.kind !== 'is-trusted') {
            recordRewriteStat(cls);
            const quasiStr = renderNode(quasi, scope, inFunction, node);
            const isStatic = cls.kind === 'static';
            const propLit = isStatic ? JSON.stringify(cls.prop) : null;
            const tagObj = tag.object as EstreeNode;
            const tagProp = tag.property as EstreeNode;
            const tagComputed = Boolean(tag.computed);
            let result: string;
            if (isSimpleObj(tagObj)) {
              const objStr = renderNode(tagObj, scope, inFunction, tag);
              const keyStr = isStatic ? propLit! : renderNode(tagProp, scope, inFunction, tag);
              const falseAccess = isStatic
                ? tagComputed
                  ? `${objStr}[${propLit}]`
                  : `${objStr}.${cls.prop}`
                : `${objStr}[${keyStr}]`;
              result = `(${windowCheck(objStr, cls)}?$gw(${objStr},${keyStr}).bind(${objStr})${quasiStr}:${falseAccess}${quasiStr})`;
            } else {
              const tmp = allocTemp();
              const objStr = renderNode(tagObj, scope, inFunction, tag);
              const keyStr = isStatic ? propLit! : renderNode(tagProp, scope, inFunction, tag);
              releaseTemp();
              const check =
                cls.kind === 'static' && cls.prop === 'top'
                  ? `(${tmp}=${objStr})===__W`
                  : `(${tmp}=${objStr})===__W||${tmp}===__D`;
              const falseAccess = isStatic
                ? tagComputed
                  ? `${tmp}[${propLit}]`
                  : `${tmp}.${cls.prop}`
                : `${tmp}[${keyStr}]`;
              result = `(${check}?$gw(${tmp},${keyStr}).bind(${tmp})${quasiStr}:${falseAccess}${quasiStr})`;
            }
            emitReplace(node.start, node.end, guardStatementStart(result, parent, node));
            return;
          }
          visit(tag.object as EstreeNode, scope, inFunction, tag);
          if (tag.computed) {
            visit(tag.property as EstreeNode, scope, inFunction, tag);
          }
          visit(quasi, scope, inFunction, node);
          return;
        }
        visit(tag, scope, inFunction, node);
        visit(quasi, scope, inFunction, node);
        return;
      }

      case 'AssignmentExpression': {
        const left = node.left as EstreeNode;
        const right = node.right as EstreeNode;
        const op = node.operator as string;
        if (
          left.type === 'Identifier' &&
          SENSITIVE_PROPS.has(left.name as string) &&
          !scope.has(left.name as string)
        ) {
          stats.rewrittenStatic++;
          const propLit = JSON.stringify(left.name);
          const valStr = renderNode(right, scope, inFunction, node);
          let result: string;
          if (op === '=') {
            result = `$sw(__W,${propLit},${valStr})`;
          } else if (op === '||=' || op === '&&=' || op === '??=') {
            const logOp = op.slice(0, 2);
            result = `($gw(__W,${propLit})${logOp}$sw(__W,${propLit},${valStr}))`;
          } else {
            result = `$swOp(__W,${propLit},${JSON.stringify(op)},${valStr})`;
          }
          emitReplace(node.start, node.end, guardStatementStart(result, parent, node));
          return;
        }

        if (left.type === 'MemberExpression') {
          const cls = classifyMember(left, scope, inFunction, true);
          if (cls.kind !== 'none' && cls.kind !== 'import-meta-url' && cls.kind !== 'is-trusted') {
            recordRewriteStat(cls);
            const result = buildMemberAssign(node, left, cls, scope, inFunction);
            emitReplace(node.start, node.end, guardStatementStart(result, parent, node));
            return;
          }
          visit(left.object as EstreeNode, scope, inFunction, left);
          if (left.computed) {
            visit(left.property as EstreeNode, scope, inFunction, left);
          }
          visit(right, scope, inFunction, node);
          return;
        }

        const destructLevel = patternNeedsDestructWrap(left, scope, inFunction);
        if (destructLevel > 0) {
          stats.rewrittenStatic++;
          visitPattern(left, scope, inFunction);
          const rhs = renderNode(right, scope, inFunction, node);
          emitReplace(right.start, right.end, wrapDestructRhs(rhs, destructLevel));
          return;
        }

        if (left.type === 'ObjectPattern' || left.type === 'ArrayPattern') {
          visitPattern(left, scope, inFunction);
        } else {
          visit(left, scope, inFunction, node);
        }
        visit(right, scope, inFunction, node);
        return;
      }

      case 'UpdateExpression': {
        const arg = node.argument as EstreeNode;
        if (arg.type === 'MemberExpression') {
          const cls = classifyMember(arg, scope, inFunction, true);
          if (cls.kind !== 'none' && cls.kind !== 'import-meta-url' && cls.kind !== 'is-trusted') {
            recordRewriteStat(cls);
            const result = buildMemberUpdate(node, arg, cls, scope, inFunction);
            emitReplace(node.start, node.end, guardStatementStart(result, parent, node));
            return;
          }
          visit(arg.object as EstreeNode, scope, inFunction, arg);
          if (arg.computed) {
            visit(arg.property as EstreeNode, scope, inFunction, arg);
          }
          return;
        }
        visit(arg, scope, inFunction, node);
        return;
      }

      case 'UnaryExpression': {
        const arg = node.argument as EstreeNode;
        if (node.operator === 'delete') {
          if (arg.type === 'MemberExpression') {
            const cls = classifyMember(arg, scope, inFunction, true);
            if (cls.kind !== 'none' && cls.kind !== 'import-meta-url' && cls.kind !== 'is-trusted') {
              recordRewriteStat(cls);
              const result = buildMemberDelete(arg, cls, scope, inFunction);
              emitReplace(node.start, node.end, guardStatementStart(result, parent, node));
              return;
            }
            visit(arg.object as EstreeNode, scope, inFunction, arg);
            if (arg.computed) {
              visit(arg.property as EstreeNode, scope, inFunction, arg);
            }
            return;
          }
          if (arg.type === 'ChainExpression') {
            handleChainExpression(arg, scope, inFunction, parent, node);
            return;
          }
        }
        visit(arg, scope, inFunction, node);
        return;
      }

      case 'MemberExpression': {
        const cls = classifyMember(node, scope, inFunction, true);
        if (cls.kind !== 'none') {
          recordRewriteStat(cls);
          const result = buildMemberRead(node, cls, scope, inFunction);
          emitReplace(node.start, node.end, guardStatementStart(result, parent, node));
          return;
        }
        visit(node.object as EstreeNode, scope, inFunction, node);
        if (node.computed) {
          visit(node.property as EstreeNode, scope, inFunction, node);
        }
        return;
      }

      case 'ObjectExpression': {
        const props = node.properties as EstreeNode[];
        for (let i = 0; i < props.length; i++) {
          const prop = props[i]!;
          if (prop.type === 'SpreadElement') {
            visit(prop.argument as EstreeNode, scope, inFunction, prop);
          } else {
            if (prop.computed) {
              visit(prop.key as EstreeNode, scope, inFunction, prop);
            }
            const val = prop.value as EstreeNode;
            if (
              prop.shorthand &&
              val.type === 'Identifier' &&
              SENSITIVE_PROPS.has(val.name as string) &&
              !scope.has(val.name as string)
            ) {
              stats.rewrittenStatic++;
              const name = val.name as string;
              emitReplace(prop.start, prop.end, `${name}:$gw(__W,${JSON.stringify(name)})`);
            } else {
              visit(val, scope, inFunction, prop);
            }
          }
        }
        return;
      }

      case 'Identifier': {
        const name = node.name as string;
        if (SENSITIVE_PROPS.has(name) && !scope.has(name)) {
          stats.rewrittenStatic++;
          emitReplace(node.start, node.end, `$gw(__W,${JSON.stringify(name)})`);
        }
        return;
      }

      case 'LabeledStatement': {
        visit(node.body as EstreeNode, scope, inFunction, node);
        return;
      }

      case 'BreakStatement':
      case 'ContinueStatement':
      case 'Literal':
      case 'ThisExpression':
      case 'Super':
      case 'MetaProperty':
      case 'DebuggerStatement':
      case 'EmptyStatement':
      case 'PrivateIdentifier':
        return;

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
                visit(item, scope, inFunction, node);
              }
            }
          } else if (val && typeof (val as EstreeNode).type === 'string') {
            visit(val as EstreeNode, scope, inFunction, node);
          }
        }
      }
    }
  }

  visit(ast, rootScope, false, null);

  const output = rootEdits.length === 0 ? code : applyEdits(code, 0, code.length, rootEdits);
  stats.transformMs = perfNow() - tTransform0;

  return { code: output, stats };
}

function applyEdits(code: string, baseStart: number, baseEnd: number, edits: Edit[]): string {
  const len = edits.length;
  if (len === 0) return code.slice(baseStart, baseEnd);

  let sorted = true;
  for (let i = 1; i < len; i++) {
    const prev = edits[i - 1]!;
    const curr = edits[i]!;
    if (curr.start < prev.start || (curr.start === prev.start && curr.kind < prev.kind)) {
      sorted = false;
      break;
    }
  }
  if (!sorted) {
    edits.sort((a, b) => a.start - b.start || a.kind - b.kind);
  }

  const chunks: string[] = [];
  let cursor = baseStart;
  for (let i = 0; i < len; i++) {
    const e = edits[i]!;
    if (e.start > cursor) {
      chunks.push(code.slice(cursor, e.start));
    }
    chunks.push(e.text);
    if (e.end > cursor) {
      cursor = e.end;
    }
  }
  if (cursor < baseEnd) {
    chunks.push(code.slice(cursor, baseEnd));
  }
  return chunks.join('');
}
