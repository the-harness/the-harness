type Token =
  | { readonly type: "or" | "and" | "not" | "lparen" | "rparen" | "eq" | "neq" | "seq" | "sneq" | "match" | "in" | "notIn" }
  | { readonly type: "str" | "ident"; readonly value: string }
  | { readonly type: "num"; readonly value: number }
  | { readonly type: "bool"; readonly value: boolean }
  | { readonly type: "regex"; readonly pattern: string; readonly flags: string };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (input.startsWith("||", i)) {
      tokens.push({ type: "or" });
      i += 2;
      continue;
    }
    if (input.startsWith("&&", i)) {
      tokens.push({ type: "and" });
      i += 2;
      continue;
    }
    if (input.startsWith("===", i)) {
      tokens.push({ type: "seq" });
      i += 3;
      continue;
    }
    if (input.startsWith("!==", i)) {
      tokens.push({ type: "sneq" });
      i += 3;
      continue;
    }
    if (input.startsWith("==", i)) {
      tokens.push({ type: "eq" });
      i += 2;
      continue;
    }
    if (input.startsWith("!=", i)) {
      tokens.push({ type: "neq" });
      i += 2;
      continue;
    }
    if (input.startsWith("=~", i)) {
      tokens.push({ type: "match" });
      i += 2;
      continue;
    }
    if (ch === "!") {
      tokens.push({ type: "not" });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let value = "";
      while (i < input.length && input[i] !== quote) {
        if (input[i] === "\\" && i + 1 < input.length) i++;
        value += input[i++];
      }
      if (input[i] === quote) i++;
      tokens.push({ type: "str", value });
      continue;
    }
    if (ch === "/" && tokens.at(-1)?.type === "match") {
      i++;
      let pattern = "";
      while (i < input.length && input[i] !== "/") {
        if (input[i] === "\\" && i + 1 < input.length) pattern += input[i++];
        pattern += input[i++];
      }
      if (input[i] === "/") i++;
      let flags = "";
      while (i < input.length && /[gimsuy]/.test(input[i]!)) flags += input[i++];
      tokens.push({ type: "regex", pattern, flags });
      continue;
    }
    const rest = input.slice(i);
    const notInMatch = /^not\s+in\b/.exec(rest);
    if (notInMatch) {
      tokens.push({ type: "notIn" });
      i += notInMatch[0].length;
      continue;
    }
    const identMatch = /^[A-Za-z0-9_.:/-]+/.exec(rest);
    if (identMatch) {
      const raw = identMatch[0];
      i += raw.length;
      if (raw === "in") tokens.push({ type: "in" });
      else if (raw === "true") tokens.push({ type: "bool", value: true });
      else if (raw === "false") tokens.push({ type: "bool", value: false });
      else if (/^-?\d+(?:\.\d+)?$/.test(raw)) tokens.push({ type: "num", value: Number(raw) });
      else tokens.push({ type: "ident", value: raw });
      continue;
    }
    i++;
  }
  return tokens;
}

type WhenEvaluator = (getContext: (key: string) => unknown) => boolean;

const MAX_WHEN_CACHE_SIZE = 2_048;
const compiledWhenCache = new Map<string, WhenEvaluator>();

function compileWhen(expression: string): WhenEvaluator {
  const tokens = tokenize(expression);
  if (!tokens.length) return () => true;
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const compileOperand = (token: Token | undefined): ((getContext: (key: string) => unknown) => unknown) => {
    if (!token) return () => undefined;
    if (token.type === "str" || token.type === "num" || token.type === "bool") {
      const value = token.value;
      return () => value;
    }
    if (token.type === "ident") {
      const key = token.value;
      return (getContext) => getContext(key);
    }
    return () => undefined;
  };

  const parseOr = (): WhenEvaluator => {
    const branches: WhenEvaluator[] = [parseAnd()];
    while (peek()?.type === "or") {
      consume();
      branches.push(parseAnd());
    }
    if (branches.length === 1) return branches[0]!;
    return (getContext) => {
      for (let i = 0; i < branches.length; i++) {
        if (branches[i]!(getContext)) return true;
      }
      return false;
    };
  };

  const parseAnd = (): WhenEvaluator => {
    const branches: WhenEvaluator[] = [parseUnary()];
    while (peek()?.type === "and") {
      consume();
      branches.push(parseUnary());
    }
    if (branches.length === 1) return branches[0]!;
    return (getContext) => {
      for (let i = 0; i < branches.length; i++) {
        if (!branches[i]!(getContext)) return false;
      }
      return true;
    };
  };

  const parseUnary = (): WhenEvaluator => {
    if (peek()?.type === "not") {
      consume();
      const inner = parseUnary();
      return (getContext) => !inner(getContext);
    }
    return parsePrimary();
  };

  const parsePrimary = (): WhenEvaluator => {
    const token = peek();
    if (!token) return () => false;
    if (token.type === "lparen") {
      consume();
      const inner = parseOr();
      if (peek()?.type === "rparen") consume();
      return inner;
    }
    const leftToken = consume();
    const left = compileOperand(leftToken);
    const op = peek();
    if (
      op &&
      (op.type === "eq" ||
        op.type === "neq" ||
        op.type === "seq" ||
        op.type === "sneq" ||
        op.type === "match" ||
        op.type === "in" ||
        op.type === "notIn")
    ) {
      consume();
      const rightToken = consume();
      if (op.type === "match") {
        if (rightToken?.type !== "regex") return () => false;
        let regex: RegExp;
        try {
          regex = new RegExp(rightToken.pattern, rightToken.flags);
        } catch {
          return () => false;
        }
        return (getContext) => {
          regex.lastIndex = 0;
          return regex.test(String(left(getContext) ?? ""));
        };
      }
      if (op.type === "in" || op.type === "notIn") {
        const right = compileOperand(rightToken);
        const isIn = op.type === "in";
        return (getContext) => {
          const leftVal = left(getContext);
          const rightVal = right(getContext);
          const present = Array.isArray(rightVal)
            ? rightVal.includes(leftVal)
            : rightVal !== null && typeof rightVal === "object"
              ? String(leftVal) in rightVal
              : false;
          return isIn ? present : !present;
        };
      }
      const right =
        rightToken?.type === "ident"
          ? () => rightToken.value
          : compileOperand(rightToken);
      if (op.type === "seq") return (getContext) => left(getContext) === right(getContext);
      if (op.type === "sneq") return (getContext) => left(getContext) !== right(getContext);
      // eslint-disable-next-line eqeqeq
      if (op.type === "eq") return (getContext) => left(getContext) == right(getContext);
      // eslint-disable-next-line eqeqeq
      return (getContext) => left(getContext) != right(getContext);
    }
    return (getContext) => Boolean(left(getContext));
  };

  return parseOr();
}

export function evaluateWhen(
  expression: string | undefined,
  getContext: (key: string) => unknown,
): boolean {
  if (!expression || !expression.trim()) return true;
  let evaluator = compiledWhenCache.get(expression);
  if (!evaluator) {
    evaluator = compileWhen(expression);
    if (compiledWhenCache.size >= MAX_WHEN_CACHE_SIZE) {
      compiledWhenCache.clear();
    }
    compiledWhenCache.set(expression, evaluator);
  }
  return evaluator(getContext);
}
