export function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

export function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

/** 末尾落在 UTF-16 代理对中间时回退一个 code unit。 */
export function sliceOnCodePointBoundary(text: string, end: number): string {
  if (end >= text.length) return text;
  let boundary = end;
  if (boundary > 0 && isHighSurrogate(text.charCodeAt(boundary - 1))) boundary -= 1;
  return text.slice(0, boundary);
}

/** 起点落在 UTF-16 代理对中间时前进一个 code unit。 */
export function codePointBoundaryStart(text: string, start: number): number {
  if (
    start > 0 &&
    start < text.length &&
    isLowSurrogate(text.charCodeAt(start)) &&
    isHighSurrogate(text.charCodeAt(start - 1))
  ) {
    return start + 1;
  }
  return start;
}

/** 按行拆分并保留行尾换行符，与 `split(/\r?\n/)` 不同，重建后与原文一致。 */
export function splitLinesKeepingEndings(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n|[\n\r])|[^\r\n]+/g) ?? [];
}
