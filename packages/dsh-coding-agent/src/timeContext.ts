const DEFAULT_REFRESH_INTERVAL_MS = 600_000;

export class DshTimeContextTracker {
  private lastInjectionTime: number | undefined;
  private lastTurn = 0;
  private stepInTurn = 0;
  private readonly timeZone: string;
  private readonly refreshIntervalMs: number;
  private readonly formatter: Intl.DateTimeFormat;

  constructor(options: { readonly timeZone?: string; readonly refreshIntervalMs?: number } = {}) {
    this.timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
    this.formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: this.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZoneName: "short",
    });
  }

  sample(turn: number): string | undefined {
    const now = Date.now();
    if (turn !== this.lastTurn) {
      this.lastTurn = turn;
      this.stepInTurn = 1;
    } else {
      this.stepInTurn += 1;
    }

    if (
      this.lastInjectionTime !== undefined &&
      now - this.lastInjectionTime < this.refreshIntervalMs
    ) {
      return undefined;
    }

    const elapsed =
      this.lastInjectionTime === undefined ? "unavailable" : formatDuration(now - this.lastInjectionTime);
    const baseline = this.stepInTurn === 1 ? "model-visible message" : "step context";
    this.lastInjectionTime = now;

    return [
      `Time sampled while preparing turn ${turn}, step ${this.stepInTurn}: ${this.formatter.format(now)}`,
      `Time zone: ${this.timeZone}`,
      `Elapsed since the preceding ${baseline}: ${elapsed}.`,
    ].join("\n");
  }
}

function formatDuration(elapsedMs: number): string {
  const totalSeconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(" ");
}
