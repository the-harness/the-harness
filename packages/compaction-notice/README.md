```ts
type CompactionReason = "manual" | "threshold" | "overflow";

class CompactionNoticeMessage extends Message {
  readonly reason: CompactionReason;
  readonly summary?: string;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly durationMs?: number;
}

class CompactionNoticeService {
  run<T>(reason: CompactionReason | undefined, task: () => Promise<CompactionNoticeOutcome<T>>): Promise<T>; // tracks live status, commits CompactionNoticeMessage, and refreshes ContextUsageService
}

const useCompactionNotice: () => void; // @harness/compaction-notice/setups: mounts service, state sync, and LLM history filter when ChatTranscriptService is present
const useCompactionNoticeWorkbench: () => void; // @harness/compaction-notice/workbench: registers transcript slots and per-session UI client
```
