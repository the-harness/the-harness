/** 轻量级 glob 匹配（支持 `*`、`**`、`?`、以及 `{a,b}` 花括号展开）。 */
function expandBraces(pattern: string): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern);
  if (!match) return [pattern];
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  return match[1]!.split(",").flatMap((part) => expandBraces(`${prefix}${part}${suffix}`));
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/^\.\//, "").replaceAll("\\", "/");
  let regex = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 2;
        } else {
          regex += ".*";
          i += 1;
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

export function matchGlob(filePath: string, pattern: string): boolean {
  const cleanFile = filePath.replace(/^\.\//, "").replaceAll("\\", "/");
  return expandBraces(pattern).some((expanded) => globToRegExp(expanded).test(cleanFile));
}

export function scopesOverlap(a: readonly string[], b: readonly string[]): boolean {
  const samples = (globs: readonly string[]) =>
    globs.map((g) => g.replace(/^\.\//, "").replace(/\/?\*\*.*$/, "").replace(/\*.*$/, ""));
  const prefixesA = samples(a);
  const prefixesB = samples(b);
  for (const pa of prefixesA) {
    for (const pb of prefixesB) {
      if (pa === "" || pb === "") return true;
      if (pa === pb || pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`)) return true;
    }
  }
  return false;
}
