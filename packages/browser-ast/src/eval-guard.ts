import { parseModule, parseScript } from 'meriyah';

interface AstNode {
  readonly type: string;
  readonly start?: number;
  readonly end?: number;
  readonly body?: unknown;
  readonly expression?: boolean;
  readonly directive?: string;
  readonly [key: string]: unknown;
}

const LOOP_TYPES = new Set([
  'ForStatement',
  'WhileStatement',
  'DoWhileStatement',
  'ForInStatement',
  'ForOfStatement',
]);

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function collectInstrumentationEdits(
  node: unknown,
  stepCall: string,
  edits: TextEdit[],
): void {
  if (Array.isArray(node)) {
    for (const item of node) collectInstrumentationEdits(item, stepCall, edits);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const ast = node as AstNode;
  if (typeof ast.type !== 'string') return;

  if (LOOP_TYPES.has(ast.type) && ast.body && typeof ast.body === 'object') {
    const body = ast.body as AstNode;
    if (typeof body.start === 'number' && typeof body.end === 'number') {
      if (body.type === 'BlockStatement') {
        edits.push({ start: body.start + 1, end: body.start + 1, text: `${stepCall};` });
      } else {
        edits.push({ start: body.start, end: body.start, text: `{${stepCall};` });
        edits.push({ start: body.end, end: body.end, text: '}' });
      }
    }
  } else if (FUNCTION_TYPES.has(ast.type) && ast.body && typeof ast.body === 'object') {
    const body = ast.body as AstNode;
    if (typeof body.start === 'number' && typeof body.end === 'number') {
      if (body.type === 'BlockStatement') {
        // Place step check after any directive prologue ("use strict", etc.) to keep directives valid.
        const stmts = Array.isArray(body.body) ? (body.body as AstNode[]) : [];
        let insertAt = body.start + 1;
        for (const stmt of stmts) {
          if (typeof stmt.directive === 'string' && typeof stmt.end === 'number') {
            insertAt = stmt.end;
          } else {
            break;
          }
        }
        edits.push({ start: insertAt, end: insertAt, text: `;${stepCall};` });
      } else if (ast.type === 'ArrowFunctionExpression' && ast.expression) {
        edits.push({ start: body.start, end: body.start, text: `(${stepCall},(` });
        edits.push({ start: body.end, end: body.end, text: '))' });
      }
    }
  }

  for (const [key, value] of Object.entries(ast)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    if (value && typeof value === 'object') collectInstrumentationEdits(value, stepCall, edits);
  }
}

function pickStepIdentifier(code: string): string {
  let candidate = '__harnessEvalStep';
  let suffix = 1;
  while (code.includes(candidate)) {
    candidate = `__harnessEvalStep_${suffix++}`;
  }
  return candidate;
}

/**
 * Instruments synchronous loops and function entries with an adaptive-stride
 * deadline & step guard so runaway loops or recursion abort cleanly instead of
 * blocking the browser main thread.
 */
export function instrumentEvalTimeout(
  code: string,
  timeoutMs: number,
  maxSteps = 300_000_000,
): string {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return code;
  let parsedAsScript = false;
  let program: AstNode;
  try {
    program = parseScript(code, { ranges: true, next: true }) as unknown as AstNode;
    parsedAsScript = true;
  } catch {
    try {
      program = parseModule(code, { ranges: true, next: true }) as unknown as AstNode;
    } catch {
      return code;
    }
  }

  const stepFn = pickStepIdentifier(code);
  const stepCall = `${stepFn}()`;
  const edits: TextEdit[] = [];
  collectInstrumentationEdits(program, stepCall, edits);
  if (edits.length === 0) return code;

  // Apply from back to front; reverse insertion order at equal offsets preserves wrapping order.
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = code;
  for (const edit of edits) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }

  const budgetMs = Math.floor(timeoutMs);
  const stepFactory =
    `(()=>{` +
    `let ticks=0,stride=1,next=1,last=Date.now();` +
    `const deadline=last+${budgetMs},max=${Math.floor(maxSteps)};` +
    `return()=>{` +
    `if(++ticks>max)throw new RangeError("Browser eval exceeded step budget (${Math.floor(maxSteps)} steps)");` +
    `if(ticks<next)return;` +
    `const now=Date.now();` +
    `if(now>deadline)throw new RangeError("Browser eval timed out after ${budgetMs}ms");` +
    `stride=now-last<5?Math.min(stride*2,64):1;` +
    `last=now;next=ticks+stride;` +
    `};})()`;

  // Preserve single-expression inputs as a single expression so CSP nonce-script
  // evaluation (`(${exprCode})`) can parse and return the value directly.
  if (
    Array.isArray(program.body) &&
    program.body.length === 1 &&
    (program.body[0] as AstNode | undefined)?.type === 'ExpressionStatement'
  ) {
    let exprText = out.trim();
    if (exprText.endsWith(';')) exprText = exprText.slice(0, -1);
    const asyncPrefix = parsedAsScript ? '' : 'async ';
    return `(${asyncPrefix}(${stepFn})=>(\n${exprText}\n))(${stepFactory})`;
  }

  const prelude = `var ${stepFn}=${stepFactory};\n`;

  const firstStmt = Array.isArray(program.body) ? (program.body[0] as AstNode | undefined) : undefined;
  const insertPos =
    firstStmt && typeof firstStmt.directive === 'string' && typeof firstStmt.end === 'number'
      ? firstStmt.end
      : 0;
  return out.slice(0, insertPos) + prelude + out.slice(insertPos);
}
