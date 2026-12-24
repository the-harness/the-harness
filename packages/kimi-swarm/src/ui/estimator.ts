import { brand } from "@harness/brand";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import type { ToolCallId } from "@harness/llm";
import type { SwarmMemberPhase, SwarmMemberSnapshot, SwarmRunSnapshot } from "../types.ts";

export const BRAILLE_LEVELS = ["⣀", "⣄", "⣤", "⣦", "⣶", "⣷", "⣿"] as const;
export const BRAILLE_EMPTY = "⣀";
export const BRAILLE_FULL = "⣿";
export const BRAILLE_RIGHT_COLUMN_FULL = "⢸";
export const COMPLETE_FILL_MS = 360;

const DEFAULT_RATE_WINDOW_MS = 45_000;
const DEFAULT_CATCHUP_TIME_MS = 1_500;
const DEFAULT_WORKLOAD_SPREAD_FACTOR = 1.5;
const DEFAULT_UNFINISHED_PROGRESS_CAP = 0.85;
const DEFAULT_MAX_BOOST_GAIN = 0.75;
const RATE_TOOL_CONFIDENCE_SCALE = 4;
const BOOST_TOOL_CONFIDENCE_SCALE = 3;
const MIN_RATE_FACTOR = 0.25;

interface MemberProgressState {
  startedAtMs?: number;
  pausedAtMs?: number;
  pausedDurationMs: number;
  terminalAtMs?: number;
  terminalKind?: "completed" | "failed" | "cancelled";
  rawTicks: number;
  displayTicks: number;
  lastEstimateAtMs?: number;
  lastTargetTicks?: number;
}

interface EstimatePrior {
  readonly completedCount: number;
  readonly typicalTotalMs: number;
  readonly typicalToolCalls: number;
  readonly typicalRatePerMs: number;
}

/** Ported from Kimi Code TUI AgentSwarmProgressEstimator: estimates braille progress for running members from completed durations and tool rates. */
export class AgentSwarmProgressEstimator {
  private readonly members = new Map<string, MemberProgressState>();
  private samplesVersion = 0;
  private priorCache: { readonly version: number; readonly prior: EstimatePrior | undefined } | undefined;

  syncSnapshot(members: readonly SwarmMemberSnapshot[], nowMs: number): void {
    const liveKeys = new Set<string>();
    for (const member of members) {
      liveKeys.add(member.key);
      const state = this.getOrCreate(member.key);
      if (member.phase === "running") {
        if (state.startedAtMs === undefined) {
          state.startedAtMs = member.startedAt ?? nowMs;
        }
        if (state.pausedAtMs !== undefined) {
          state.pausedDurationMs += Math.max(0, nowMs - state.pausedAtMs);
          state.pausedAtMs = undefined;
        }
        if (member.ticks > state.rawTicks) {
          state.rawTicks = member.ticks;
          state.displayTicks = Math.max(state.displayTicks + 1, member.ticks);
          this.samplesVersion += 1;
        }
        state.terminalAtMs = undefined;
        state.terminalKind = undefined;
      } else if (member.phase === "queued" || member.phase === "suspended") {
        if (state.startedAtMs !== undefined && state.terminalKind === undefined) {
          state.pausedAtMs ??= nowMs;
        }
      } else if (member.phase === "completed" || member.phase === "failed" || member.phase === "cancelled") {
        if (state.startedAtMs === undefined) state.startedAtMs = member.startedAt ?? nowMs;
        if (state.pausedAtMs !== undefined) {
          state.pausedDurationMs += Math.max(0, nowMs - state.pausedAtMs);
          state.pausedAtMs = undefined;
        }
        if (member.ticks > state.rawTicks) state.rawTicks = member.ticks;
        if (state.terminalKind !== member.phase) {
          state.terminalKind = member.phase;
          state.terminalAtMs = member.endedAt ?? nowMs;
          this.samplesVersion += 1;
        }
      }
    }
    for (const key of this.members.keys()) {
      if (!liveKeys.has(key)) {
        this.members.delete(key);
        this.samplesVersion += 1;
      }
    }
  }

  estimateDisplayTicks(
    memberKey: string,
    phase: SwarmMemberPhase,
    capacityTicks: number,
    nowMs: number,
  ): number {
    const state = this.getOrCreate(memberKey);
    const safeCapacity = Math.max(1, capacityTicks);
    const rawTicks = state.rawTicks;
    const prevDisplay = Math.max(state.displayTicks, rawTicks);
    const prior = this.buildPrior();

    if (phase !== "running" || rawTicks <= 0 || prior === undefined) {
      state.displayTicks = prevDisplay;
      state.lastEstimateAtMs = nowMs;
      state.lastTargetTicks = undefined;
      return prevDisplay;
    }

    const activeElapsedMs = this.activeElapsedMs(state, nowMs);
    const completedConfidence = prior.completedCount / (prior.completedCount + 2);
    const rateConfidence = rawTicks / (rawTicks + RATE_TOOL_CONFIDENCE_SCALE);
    const ownRate = activeElapsedMs > 0 ? rawTicks / activeElapsedMs : prior.typicalRatePerMs;
    const blendedRate =
      rateConfidence * ownRate + (1 - rateConfidence) * prior.typicalRatePerMs;
    const clampedRate = Math.max(blendedRate, prior.typicalRatePerMs * MIN_RATE_FACTOR);
    const remainingMs = Math.max(0, prior.typicalTotalMs - activeElapsedMs);
    const baseRemainingTools = Math.max(0, prior.typicalToolCalls - rawTicks);
    const estimatedTotal = Math.max(
      rawTicks + baseRemainingTools,
      rawTicks + Math.min(remainingMs * clampedRate, DEFAULT_WORKLOAD_SPREAD_FACTOR * prior.typicalToolCalls),
    );
    const estimatedProgress = Math.min(DEFAULT_UNFINISHED_PROGRESS_CAP, rawTicks / Math.max(1, estimatedTotal));
    const rawProgress = Math.min(1, rawTicks / safeCapacity);
    if (estimatedProgress <= rawProgress) {
      state.displayTicks = prevDisplay;
      state.lastEstimateAtMs = nowMs;
      state.lastTargetTicks = undefined;
      return prevDisplay;
    }

    const toolConfidence = rawTicks / (rawTicks + BOOST_TOOL_CONFIDENCE_SCALE);
    const boostGain = DEFAULT_MAX_BOOST_GAIN * completedConfidence * toolConfidence;
    const targetProgress = rawProgress + boostGain * (estimatedProgress - rawProgress);
    const targetTicks = Math.max(rawTicks, targetProgress * safeCapacity);

    const dt = state.lastEstimateAtMs !== undefined ? Math.max(0, nowMs - state.lastEstimateAtMs) : 0;
    const alpha = 1 - Math.exp(-dt / DEFAULT_CATCHUP_TIME_MS);
    const nextDisplay = Math.min(targetTicks, prevDisplay + (targetTicks - prevDisplay) * alpha);

    state.displayTicks = nextDisplay;
    state.lastEstimateAtMs = nowMs;
    state.lastTargetTicks = targetTicks;
    return nextDisplay;
  }

  private getOrCreate(key: string): MemberProgressState {
    let state = this.members.get(key);
    if (!state) {
      state = { pausedDurationMs: 0, rawTicks: 0, displayTicks: 0 };
      this.members.set(key, state);
    }
    return state;
  }

  private activeElapsedMs(state: MemberProgressState, nowMs: number): number {
    if (state.startedAtMs === undefined) return 0;
    const end = state.terminalAtMs ?? state.pausedAtMs ?? nowMs;
    return Math.max(0, end - state.startedAtMs - state.pausedDurationMs);
  }

  private buildPrior(): EstimatePrior | undefined {
    if (this.priorCache?.version === this.samplesVersion) return this.priorCache.prior;
    const completed = [...this.members.values()].filter(
      (s) => s.terminalKind === "completed" && s.startedAtMs !== undefined && s.terminalAtMs !== undefined,
    );
    if (completed.length === 0) {
      this.priorCache = { version: this.samplesVersion, prior: undefined };
      return undefined;
    }
    const durations = completed
      .map((s) => Math.max(1, (s.terminalAtMs ?? 0) - (s.startedAtMs ?? 0) - s.pausedDurationMs))
      .sort((a, b) => a - b);
    const ticks = completed.map((s) => Math.max(1, s.rawTicks)).sort((a, b) => a - b);
    const medianDuration = durations[Math.floor(durations.length / 2)]!;
    const medianTicks = ticks[Math.floor(ticks.length / 2)]!;
    const prior: EstimatePrior = {
      completedCount: completed.length,
      typicalTotalMs: Math.min(DEFAULT_RATE_WINDOW_MS * 4, medianDuration),
      typicalToolCalls: medianTicks,
      typicalRatePerMs: medianTicks / Math.max(1, medianDuration),
    };
    this.priorCache = { version: this.samplesVersion, prior };
    return prior;
  }
}

export interface BrailleSegment {
  readonly char: string;
  readonly filled: boolean;
}

export function buildBrailleCells(
  ticks: number,
  phase: SwarmMemberPhase,
  barWidth = 8,
  phaseElapsedMs = 0,
): BrailleSegment[] {
  const safeWidth = Math.max(1, barWidth);
  const stepsPerCell = BRAILLE_LEVELS.length - 1;
  const maxSteps = safeWidth * stepsPerCell;

  let displayTicks = ticks;
  if (phase === "completed") {
    const ratio = Math.min(1, Math.max(0, phaseElapsedMs) / COMPLETE_FILL_MS);
    const remaining = Math.max(0, maxSteps - ticks);
    displayTicks = ticks + remaining * ratio;
  }

  const rounded = Math.max(0, Math.round(displayTicks));
  const clamped = Math.min(maxSteps, rounded);
  const cells: BrailleSegment[] = [];
  for (let i = 0; i < safeWidth; i++) {
    const cellTicks = Math.max(0, Math.min(stepsPerCell, clamped - i * stepsPerCell));
    cells.push({
      char: BRAILLE_LEVELS[cellTicks]!,
      filled: cellTicks > 0,
    });
  }
  return cells;
}

export function extractPartialSwarmArgs(rawArgs?: string): {
  readonly description?: string;
  readonly subagentType?: string;
  readonly promptTemplate?: string;
  readonly items: readonly string[];
} {
  if (!rawArgs) return { items: [] };
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    return {
      description: typeof parsed["description"] === "string" ? parsed["description"] : undefined,
      subagentType: typeof parsed["subagent_type"] === "string" ? parsed["subagent_type"] : undefined,
      promptTemplate:
        typeof parsed["prompt_template"] === "string" ? parsed["prompt_template"] : undefined,
      items: Array.isArray(parsed["items"])
        ? parsed["items"].filter((i): i is string => typeof i === "string")
        : [],
    };
  } catch {
    const descMatch = /"description"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(rawArgs);
    const typeMatch = /"subagent_type"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(rawArgs);
    const tplMatch = /"prompt_template"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(rawArgs);
    const itemsMatch = /"items"\s*:\s*\[([\s\S]*)/.exec(rawArgs);
    const items: string[] = [];
    if (itemsMatch) {
      const itemRegex = /"((?:\\.|[^"\\])*)"/g;
      let m: RegExpExecArray | null;
      while ((m = itemRegex.exec(itemsMatch[1]!)) !== null) {
        try {
          items.push(JSON.parse(`"${m[1]!}"`) as string);
        } catch {
          items.push(m[1]!);
        }
      }
    }
    return {
      description: descMatch ? safeUnescapeJson(descMatch[1]!) : undefined,
      subagentType: typeMatch ? safeUnescapeJson(typeMatch[1]!) : undefined,
      promptTemplate: tplMatch ? safeUnescapeJson(tplMatch[1]!) : undefined,
      items,
    };
  }
}

function safeUnescapeJson(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

export function parseAgentSwarmXmlSnapshot(
  toolCallId: ToolCallId,
  description: string,
  output: string,
): SwarmRunSnapshot | undefined {
  if (!output.includes("<agent_swarm_result>")) return undefined;
  const members: SwarmMemberSnapshot[] = [];
  const tagRegex = /<subagent\b([^>]*)>([\s\S]*?)<\/subagent>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(output)) !== null) {
    const attrs = match[1] ?? "";
    const body = (match[2] ?? "").trim();
    const rawAgentId = attrValue(attrs, "agent_id");
    const agentId = rawAgentId !== undefined ? brand<KimiSubagentId>(rawAgentId) : undefined;
    const item = attrValue(attrs, "item");
    const outcome = attrValue(attrs, "outcome") ?? "completed";
    const mode = attrValue(attrs, "mode");
    const phase: SwarmMemberPhase =
      outcome === "completed" ? "completed" : outcome === "aborted" ? "cancelled" : "failed";
    const index = members.length + 1;
    const preview = body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    members.push({
      index,
      key: `${toolCallId}:${String(index)}`,
      kind: mode === "resume" ? "resume" : "spawn",
      agentId,
      profileName: "coder",
      item,
      prompt: "",
      phase,
      ticks: phase === "completed" ? 48 : 8,
      ...(phase === "completed"
        ? { completedText: preview ?? "Done" }
        : { failureText: preview ?? outcome }),
    });
  }
  if (members.length === 0) return undefined;
  return {
    toolCallId,
    description,
    subagentType: "coder",
    inputComplete: true,
    members,
    failed: members.some((m) => m.phase === "failed") && members.every((m) => m.phase !== "completed"),
    aborted: members.every((m) => m.phase === "cancelled"),
    startedAt: 0,
    endedAt: 1,
  };
}

function attrValue(attrs: string, name: string): string | undefined {
  const regex = new RegExp(`\\b${name}="([^"]*)"`);
  const m = regex.exec(attrs);
  if (!m) return undefined;
  return m[1]!
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
