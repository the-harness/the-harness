import type { AgentLoop } from "@harness/agent-loop";
import { AbortedErrorInfo } from "@harness/llm";
import { variant } from "@harness/variants";

@variant("core:chat-session:stop-steered")
export class SteeredStopReason extends AbortedErrorInfo {}

interface SteerState {
  controller: AbortController;
  hasChunk: boolean;
}

const steerStates = new WeakMap<AgentLoop, SteerState>();

function getSteerState(loop: AgentLoop): SteerState {
  let state = steerStates.get(loop);
  if (!state) {
    state = { controller: new AbortController(), hasChunk: false };
    steerStates.set(loop, state);
  }
  return state;
}

export function markSteerChunk(loop: AgentLoop): void {
  getSteerState(loop).hasChunk = true;
}

export function getSteerSignal(loop: AgentLoop): AbortSignal {
  return getSteerState(loop).controller.signal;
}

export function notifySteer(loop: AgentLoop): void {
  const state = getSteerState(loop);
  state.controller.abort(new Error("Steered by user"));
  if (!state.hasChunk) {
    loop.abort(SteeredStopReason.create({ message: "Steered by user" }));
  }
}

export function resetSteerStep(loop: AgentLoop): void {
  const state = getSteerState(loop);
  state.controller = new AbortController();
  state.hasChunk = false;
}
