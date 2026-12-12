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

export function evaluateWhen(
  expression: string | undefined,
  getContext: (key: string) => unknown,
): boolean {
  if (!expression || !expression.trim()) return true;
  const tokens = tokenize(expression);
  if (!tokens.length) return true;
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const resolveOperand = (token: Token | undefined): unknown => {
    if (!token) return undefined;
    if (token.type === "str" || token.type === "num" || token.type === "bool") return token.value;
    if (token.type === "ident") return getContext(token.value);
    return undefined;
  };

  const parseOr = (): boolean => {
    let left = parseAnd();
    while (peek()?.type === "or") {
      consume();
      const right = parseAnd();
      left = left || right;
    }
    return left;
  };

  const parseAnd = (): boolean => {
    let left = parseUnary();
    while (peek()?.type === "and") {
      consume();
      const right = parseUnary();
      left = left && right;
    }
    return left;
  };

  const parseUnary = (): boolean => {
    if (peek()?.type === "not") {
      consume();
      return !parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): boolean => {
    const token = peek();
    if (!token) return false;
    if (token.type === "lparen") {
      consume();
      const value = parseOr();
      if (peek()?.type === "rparen") consume();
      return value;
    }
    const leftToken = consume();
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
      const leftVal = resolveOperand(leftToken);
      if (op.type === "match") {
        if (rightToken?.type !== "regex") return false;
        try {
          return new RegExp(rightToken.pattern, rightToken.flags).test(String(leftVal ?? ""));
        } catch {
          return false;
        }
      }
      if (op.type === "in" || op.type === "notIn") {
        const rightVal = resolveOperand(rightToken);
        const present = Array.isArray(rightVal)
          ? rightVal.includes(leftVal)
          : rightVal !== null && typeof rightVal === "object"
            ? String(leftVal) in rightVal
            : false;
        return op.type === "in" ? present : !present;
      }
      const rightVal = rightToken?.type === "ident" ? rightToken.value : resolveOperand(rightToken);
      if (op.type === "seq") return leftVal === rightVal;
      if (op.type === "sneq") return leftVal !== rightVal;
      // eslint-disable-next-line eqeqeq
      if (op.type === "eq") return leftVal == rightVal;
      // eslint-disable-next-line eqeqeq
      return leftVal != rightVal;
    }
    return Boolean(resolveOperand(leftToken));
  };

  return parseOr();
}
