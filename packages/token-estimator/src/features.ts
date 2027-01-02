export const FEATURE_COUNT = 8;
export const FEATURE_DIM = FEATURE_COUNT;

export type TextFeatures = Float64Array;

export const PRIOR_WEIGHTS: readonly number[] = [
  0.23, // asciiAlpha
  0.45, // asciiDigit
  0.20, // asciiSpace
  0.60, // newlines
  0.55, // asciiPunct
  0.90, // cjk
  0.55, // otherUtf8Bytes
  4.0, // structUnits
];

export const MIN_WEIGHTS: readonly number[] = [
  0.12, // asciiAlpha
  0.25, // asciiDigit
  0.05, // asciiSpace
  0.15, // newlines
  0.20, // asciiPunct
  0.40, // cjk
  0.20, // otherUtf8Bytes
  0.0, // structUnits
];

export const MAX_WEIGHTS: readonly number[] = [
  0.85, // asciiAlpha
  1.25, // asciiDigit
  0.80, // asciiSpace
  1.30, // newlines
  1.35, // asciiPunct
  2.20, // cjk
  1.20, // otherUtf8Bytes
  20.0, // structUnits
];

export function zeroFeatures(): TextFeatures {
  return new Float64Array(FEATURE_COUNT);
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return (
    a[0]! * b[0]! +
    a[1]! * b[1]! +
    a[2]! * b[2]! +
    a[3]! * b[3]! +
    a[4]! * b[4]! +
    a[5]! * b[5]! +
    a[6]! * b[6]! +
    a[7]! * b[7]!
  );
}

export function addFeatures(a: ArrayLike<number>, b: ArrayLike<number>): TextFeatures {
  const out = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i += 1) {
    out[i] = a[i]! + b[i]!;
  }
  return out;
}

export function addFeaturesInto(target: TextFeatures, source: ArrayLike<number>): void {
  for (let i = 0; i < FEATURE_COUNT; i += 1) {
    target[i] = target[i]! + source[i]!;
  }
}

export function subtractFeatures(a: ArrayLike<number>, b: ArrayLike<number>): TextFeatures {
  const out = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i += 1) {
    out[i] = a[i]! - b[i]!;
  }
  return out;
}

export function hasNonNegativeDelta(delta: ArrayLike<number>): boolean {
  let hasPositive = false;
  for (let i = 0; i < FEATURE_COUNT; i += 1) {
    const value = delta[i]!;
    if (value < 0) return false;
    if (value > 0) hasPositive = true;
  }
  return hasPositive;
}

function isCjkBmp(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f)
  );
}

export function accumulateTextFeatures(out: TextFeatures, text: string): void {
  const len = text.length;
  let alpha = 0;
  let digit = 0;
  let space = 0;
  let newlines = 0;
  let punct = 0;
  let cjk = 0;
  let otherBytes = 0;

  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
        alpha += 1;
      } else if (code >= 0x30 && code <= 0x39) {
        digit += 1;
      } else if (code === 0x20 || code === 0x09 || code === 0x0d) {
        space += 1;
      } else if (code === 0x0a) {
        newlines += 1;
      } else if (code >= 0x21 && code <= 0x7e) {
        punct += 1;
      } else {
        otherBytes += 1;
      }
    } else if (code < 0x800) {
      otherBytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        const cp = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i += 1;
        if (cp >= 0x20000 && cp <= 0x323af) {
          cjk += 1;
        } else {
          otherBytes += 4;
        }
      } else {
        otherBytes += 3;
      }
    } else if (isCjkBmp(code)) {
      cjk += 1;
    } else {
      otherBytes += 3;
    }
  }

  out[0] = out[0]! + alpha;
  out[1] = out[1]! + digit;
  out[2] = out[2]! + space;
  out[3] = out[3]! + newlines;
  out[4] = out[4]! + punct;
  out[5] = out[5]! + cjk;
  out[6] = out[6]! + otherBytes;
}

export function extractTextFeatures(text: string): TextFeatures {
  const out = zeroFeatures();
  accumulateTextFeatures(out, text);
  return out;
}

export function estimateTextTokens(text: string): number {
  return Math.ceil(Math.max(0, dot(PRIOR_WEIGHTS, extractTextFeatures(text))));
}
