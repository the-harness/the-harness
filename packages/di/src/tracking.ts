import { enableTracking, pauseTracking, resetTracking, type EffectScope } from "reactivity";

// True while a setup body runs. Setups track only reads made through trackSetupDependency.
let trackingSetup = false;

export function untracked<T>(fn: () => T, setupBody = false): T {
  const prevTrackingSetup = trackingSetup;
  trackingSetup = setupBody;
  pauseTracking();
  try {
    return fn();
  } finally {
    resetTracking();
    trackingSetup = prevTrackingSetup;
  }
}

export function trackSetupDependency<T>(read: () => T): T {
  if (!trackingSetup) return read();
  enableTracking();
  try {
    return read();
  } finally {
    resetTracking();
  }
}

export function stopUntracked(scope: EffectScope | undefined): void {
  if (scope !== undefined) untracked(() => scope.stop());
}
