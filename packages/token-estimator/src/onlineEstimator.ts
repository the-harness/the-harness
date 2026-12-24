import type { ModelId } from "@harness/model";
import {
  dot,
  extractTextFeatures,
  FEATURE_COUNT,
  MAX_WEIGHTS,
  MIN_WEIGHTS,
  PRIOR_WEIGHTS,
} from "./features.ts";

export const PRIOR_STRENGTH = 0.4;
export const FORGETTING_FACTOR = 0.01;
export const HUBER_DELTA = 0.25;
export const MAX_RELATIVE_OUTLIER = 4.0;
export const MIN_TOKENS_FOR_UPDATE = 20;

export interface PersistedModelRlsState {
  readonly lambda: readonly number[];
  readonly b: readonly number[];
  readonly weights: readonly number[];
  readonly emaRatioB: number;
  readonly countA: number;
  readonly countB: number;
}

interface ModelRlsState {
  readonly modelId: ModelId;
  readonly lambda: Float64Array;
  readonly b: Float64Array;
  weights: Float64Array;
  emaRatioB: number;
  countA: number;
  countB: number;
}

function createLambda0Diag(priorStrength: number): Float64Array {
  const diag = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i += 1) {
    const w0 = PRIOR_WEIGHTS[i]!;
    diag[i] = priorStrength / (w0 * w0);
  }
  return diag;
}

function clampWeights(w: ArrayLike<number>): Float64Array {
  const out = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i += 1) {
    out[i] = Math.min(MAX_WEIGHTS[i]!, Math.max(MIN_WEIGHTS[i]!, w[i]!));
  }
  return out;
}

export function solveCholesky8(lambda: Float64Array, b: Float64Array): Float64Array {
  const n = FEATURE_COUNT;
  const L = new Float64Array(n * n);

  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = lambda[i * n + j]!;
      for (let k = 0; k < j; k += 1) {
        sum -= L[i * n + k]! * L[j * n + k]!;
      }
      if (i === j) {
        if (sum <= 1e-12) {
          return Float64Array.from(PRIOR_WEIGHTS);
        }
        L[i * n + j] = Math.sqrt(sum);
      } else {
        L[i * n + j] = sum / L[j * n + j]!;
      }
    }
  }

  const z = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = b[i]!;
    for (let k = 0; k < i; k += 1) {
      sum -= L[i * n + k]! * z[k]!;
    }
    z[i] = sum / L[i * n + i]!;
  }

  const w = new Float64Array(n);
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = z[i]!;
    for (let k = i + 1; k < n; k += 1) {
      sum -= L[k * n + i]! * w[k]!;
    }
    w[i] = sum / L[i * n + i]!;
  }

  return clampWeights(w);
}

function isFiniteNumberArray(value: unknown, length: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((v) => typeof v === "number" && Number.isFinite(v))
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function serializeModelRlsState(state: ModelRlsState): string {
  const payload: PersistedModelRlsState = {
    lambda: Array.from(state.lambda),
    b: Array.from(state.b),
    weights: Array.from(state.weights),
    emaRatioB: state.emaRatioB,
    countA: state.countA,
    countB: state.countB,
  };
  return JSON.stringify(payload);
}

export function deserializeModelRlsState(
  modelId: ModelId,
  raw: string,
): ModelRlsState | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (
    !isFiniteNumberArray(obj.lambda, FEATURE_COUNT * FEATURE_COUNT) ||
    !isFiniteNumberArray(obj.b, FEATURE_COUNT) ||
    !isFiniteNumberArray(obj.weights, FEATURE_COUNT) ||
    !isFiniteNumber(obj.emaRatioB) ||
    !isFiniteNumber(obj.countA) ||
    !isFiniteNumber(obj.countB)
  ) {
    return undefined;
  }

  return {
    modelId,
    lambda: Float64Array.from(obj.lambda),
    b: Float64Array.from(obj.b),
    weights: clampWeights(obj.weights),
    emaRatioB: obj.emaRatioB,
    countA: Math.max(0, Math.trunc(obj.countA)),
    countB: Math.max(0, Math.trunc(obj.countB)),
  };
}

export class OnlineTokenEstimator {
  private readonly lambda0Diag = createLambda0Diag(PRIOR_STRENGTH);
  private readonly b0 = new Float64Array(FEATURE_COUNT);
  private readonly models = new Map<ModelId, ModelRlsState>();

  constructor() {
    for (let i = 0; i < FEATURE_COUNT; i += 1) {
      this.b0[i] = this.lambda0Diag[i]! * PRIOR_WEIGHTS[i]!;
    }
  }

  private getOrCreateModel(modelId: ModelId): ModelRlsState {
    let state = this.models.get(modelId);
    if (state === undefined) {
      const lambda = new Float64Array(FEATURE_COUNT * FEATURE_COUNT);
      const b = new Float64Array(FEATURE_COUNT);
      for (let i = 0; i < FEATURE_COUNT; i += 1) {
        lambda[i * FEATURE_COUNT + i] = this.lambda0Diag[i]!;
        b[i] = this.b0[i]!;
      }
      state = {
        modelId,
        lambda,
        b,
        weights: Float64Array.from(PRIOR_WEIGHTS),
        emaRatioB: 1.0,
        countA: 0,
        countB: 0,
      };
      this.models.set(modelId, state);
    }
    return state;
  }

  loadModel(modelId: ModelId, rawState: string): void {
    const state = deserializeModelRlsState(modelId, rawState);
    if (state !== undefined) {
      this.models.set(modelId, state);
    }
  }

  getWeights(modelId: ModelId): ArrayLike<number> {
    return this.models.get(modelId)?.weights ?? PRIOR_WEIGHTS;
  }

  estimateFeatures(features: ArrayLike<number>, modelId: ModelId): number {
    return Math.ceil(Math.max(0, dot(this.getWeights(modelId), features)));
  }

  estimateText(text: string, modelId: ModelId): number {
    return this.estimateFeatures(extractTextFeatures(text), modelId);
  }

  getSerializedState(modelId: ModelId): string | undefined {
    const state = this.models.get(modelId);
    return state !== undefined ? serializeModelRlsState(state) : undefined;
  }

  private observeFeatures(
    state: ModelRlsState,
    phi: ArrayLike<number>,
    actualTokens: number,
    obsWeight = 1.0,
  ): boolean {
    if (!Number.isFinite(actualTokens) || actualTokens < MIN_TOKENS_FOR_UPDATE) {
      return false;
    }

    const priorPred = dot(PRIOR_WEIGHTS, phi);
    if (priorPred < 5) {
      return false;
    }

    const s = Math.max(priorPred, 100);
    const phiTilde = new Float64Array(FEATURE_COUNT);
    for (let i = 0; i < FEATURE_COUNT; i += 1) {
      phiTilde[i] = phi[i]! / s;
    }
    const yTilde = actualTokens / s;

    const yHatTilde = dot(state.weights, phi) / s;
    const absR = Math.abs(yTilde - yHatTilde);
    if (absR > MAX_RELATIVE_OUTLIER) {
      return false;
    }

    const huber = absR <= HUBER_DELTA ? 1.0 : HUBER_DELTA / absR;
    const rho = huber * obsWeight;

    // Directional prior-anchored forgetting: forget feature i proportionally to its share of
    // this observation so sparse features (e.g. digits, CJK) are not erased by unrelated text.
    const gammaVec = new Float64Array(FEATURE_COUNT);
    const dVec = new Float64Array(FEATURE_COUNT);
    for (let i = 0; i < FEATURE_COUNT; i += 1) {
      const share = Math.min(1, (PRIOR_WEIGHTS[i]! * phi[i]!) / s);
      const gi = FORGETTING_FACTOR * share;
      gammaVec[i] = gi;
      dVec[i] = Math.sqrt(1 - gi);
    }

    const lambda = state.lambda;
    const b = state.b;
    const wCurr = state.weights;
    const newB = new Float64Array(FEATURE_COUNT);

    for (let i = 0; i < FEATURE_COUNT; i += 1) {
      const pi = phiTilde[i]!;
      const di = dVec[i]!;
      const gi = gammaVec[i]!;
      let dldW = 0;
      for (let j = 0; j < FEATURE_COUNT; j += 1) {
        const idx = i * FEATURE_COUNT + j;
        const scaled = di * dVec[j]! * lambda[idx]!;
        dldW += scaled * wCurr[j]!;
        let val = scaled + rho * pi * phiTilde[j]!;
        if (i === j) {
          val += gi * this.lambda0Diag[i]!;
        }
        lambda[idx] = val;
      }
      newB[i] = dldW + gi * this.b0[i]! + rho * yTilde * pi;
    }
    for (let i = 0; i < FEATURE_COUNT; i += 1) {
      b[i] = newB[i]!;
    }

    state.weights = solveCholesky8(lambda, b);
    return true;
  }

  observeChannelB(
    modelId: ModelId,
    deltaPhi: ArrayLike<number>,
    deltaInputTokens: number,
  ): boolean {
    if (!Number.isFinite(deltaInputTokens) || deltaInputTokens < MIN_TOKENS_FOR_UPDATE) {
      return false;
    }

    const priorPredB = dot(PRIOR_WEIGHTS, deltaPhi);
    if (priorPredB < MIN_TOKENS_FOR_UPDATE) {
      return false;
    }

    const state = this.getOrCreateModel(modelId);
    let dirty = false;
    const ratioB = deltaInputTokens / priorPredB;
    if (Number.isFinite(ratioB) && ratioB > 0.2 && ratioB < 5.0) {
      const alpha = state.countB === 0 ? 1.0 : Math.max(0.15, 1 / (state.countB + 1));
      state.emaRatioB = state.emaRatioB + alpha * (ratioB - state.emaRatioB);
      state.countB += 1;
      dirty = true;
    }

    if (this.observeFeatures(state, deltaPhi, deltaInputTokens, 1.0)) {
      dirty = true;
    }
    return dirty;
  }

  observeChannelA(
    modelId: ModelId,
    outPhi: ArrayLike<number>,
    outputTokens: number,
  ): boolean {
    if (!Number.isFinite(outputTokens) || outputTokens < MIN_TOKENS_FOR_UPDATE) {
      return false;
    }

    const priorPredA = dot(PRIOR_WEIGHTS, outPhi);
    if (priorPredA < 5) {
      return false;
    }

    const state = this.getOrCreateModel(modelId);
    const ratioA = outputTokens / priorPredA;
    if (!Number.isFinite(ratioA) || ratioA < 0.4) {
      return false;
    }

    // B+guardedA: block hidden-thinking inflation before Channel B arrives (ratioA > 1.6),
    // and once Channel B has observations, gate against 1.35 * emaRatioB.
    if (state.countB === 0) {
      if (ratioA > 1.6) return false;
    } else if (ratioA > 1.35 * state.emaRatioB) {
      return false;
    }

    const updated = this.observeFeatures(state, outPhi, outputTokens, 1.0);
    if (updated) {
      state.countA += 1;
    }
    return updated;
  }
}
