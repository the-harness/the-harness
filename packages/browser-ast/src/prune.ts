import { isProvablyNonWindowExpr, isProvablyNumericExpr, type Scope } from './scope.ts';
import type { EstreeNode } from './types.ts';

export const SENSITIVE_PROPS = new Set<string>(['location', 'top']);
export const ALL_SENSITIVE_PROPS = new Set<string>(['location', 'top', 'isTrusted']);

export function getStaticStringValue(node: EstreeNode | null | undefined): string | null {
  if (!node) return null;
  let cur: EstreeNode = node;
  while (cur.type === 'ParenthesizedExpression') {
    cur = cur.expression as EstreeNode;
  }
  if (cur.type === 'Literal' && typeof cur.value === 'string') {
    return cur.value;
  }
  if (cur.type === 'TemplateLiteral') {
    const expressions = cur.expressions as EstreeNode[];
    const quasis = cur.quasis as Array<{ value: { cooked?: string | null; raw: string } }>;
    if (expressions.length === 0 && quasis.length === 1) {
      const q = quasis[0]!;
      return q.value.cooked ?? q.value.raw;
    }
  }
  return null;
}

function isProvablyNonSensitiveKey(
  node: EstreeNode | null | undefined,
  scope: Scope,
): boolean {
  if (!node) return false;
  let cur: EstreeNode = node;
  while (cur.type === 'ParenthesizedExpression') {
    cur = cur.expression as EstreeNode;
  }

  if (isProvablyNumericExpr(cur, scope)) {
    return true;
  }

  switch (cur.type) {
    case 'Literal': {
      if (typeof cur.value === 'string') {
        return !ALL_SENSITIVE_PROPS.has(cur.value);
      }
      return true;
    }

    case 'TemplateLiteral': {
      const expressions = cur.expressions as EstreeNode[];
      const quasis = cur.quasis as Array<{ value: { cooked?: string | null; raw: string } }>;
      if (expressions.length === 0 && quasis.length === 1) {
        const q = quasis[0]!;
        const val = q.value.cooked ?? q.value.raw;
        return !ALL_SENSITIVE_PROPS.has(val);
      }
      const first = quasis[0]?.value?.cooked ?? '';
      if (
        first.length > 0 &&
        !'location'.startsWith(first) &&
        !'top'.startsWith(first) &&
        !'isTrusted'.startsWith(first)
      ) {
        return true;
      }
      const last = quasis[quasis.length - 1]?.value?.cooked ?? '';
      if (
        last.length > 0 &&
        !'location'.endsWith(last) &&
        !'top'.endsWith(last) &&
        !'isTrusted'.endsWith(last)
      ) {
        return true;
      }
      return false;
    }

    case 'UpdateExpression':
    case 'UnaryExpression':
      return true;

    case 'BinaryExpression': {
      const op = cur.operator as string;
      if (op !== '+') {
        return true;
      }
      const left = cur.left as EstreeNode;
      const right = cur.right as EstreeNode;
      if (
        (left.type === 'Literal' && typeof left.value === 'number') ||
        (right.type === 'Literal' && typeof right.value === 'number')
      ) {
        return true;
      }
      if (left.type === 'Literal' && typeof left.value === 'string' && left.value.length > 0) {
        if (
          !'location'.startsWith(left.value) &&
          !'top'.startsWith(left.value) &&
          !'isTrusted'.startsWith(left.value)
        ) {
          return true;
        }
      }
      if (right.type === 'Literal' && typeof right.value === 'string' && right.value.length > 0) {
        if (
          !'location'.endsWith(right.value) &&
          !'top'.endsWith(right.value) &&
          !'isTrusted'.endsWith(right.value)
        ) {
          return true;
        }
      }
      return false;
    }

    case 'SequenceExpression': {
      const exprs = cur.expressions as EstreeNode[];
      return isProvablyNonSensitiveKey(exprs[exprs.length - 1], scope);
    }

    case 'ConditionalExpression':
      return (
        isProvablyNonSensitiveKey(cur.consequent as EstreeNode, scope) &&
        isProvablyNonSensitiveKey(cur.alternate as EstreeNode, scope)
      );

    default:
      return false;
  }
}

export function canPruneComputedMember(
  node: EstreeNode,
  scope: Scope,
  inFunction: boolean,
): boolean {
  const obj = node.object as EstreeNode;
  const prop = node.property as EstreeNode;

  if (isProvablyNonSensitiveKey(prop, scope)) {
    return true;
  }

  if (isProvablyNonWindowExpr(obj, scope)) {
    return true;
  }
  if (obj.type === 'Identifier') {
    const name = obj.name as string;
    if (inFunction && name === 'arguments' && !scope.has('arguments')) {
      return true;
    }
    if (scope.isConstNonWindow(name)) {
      return true;
    }
  }

  return false;
}
