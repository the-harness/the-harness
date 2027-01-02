export type TrajectoryKind =
  | "system"
  | "user"
  | "context"
  | "compacted"
  | "assistant"
  | "tool"
  | "subtool";

export type TrajectoryStatus = "complete" | "running" | "error";

export type TrajectoryDetailTab =
  | "code"
  | "summary"
  | "preview"
  | "raw"
  | "source"
  | "payload"
  | "result"
  | "schema"
  | "timing"
  | "usage"
  | "options"
  | "diff"
  | "systemPrompt"
  | "tools";

export interface TrajectoryUsage {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  reasoning?: number;
}

export interface TrajectoryToolDefinition {
  name: string;
  description?: string;
  parameters?: unknown;
  deferLoading?: true;
}

export interface TrajectoryContentBlock {
  type: "text" | "thinking" | "tool-call" | "image";
  content?: string;
  toolName?: string;
  callId?: string;
  input?: unknown;
  url?: string;
  alt?: string;
  attachment?: Readonly<Record<string, unknown>>;
  original?: unknown;
}

export interface TrajectoryRequestDetails {
  id: string;
  number?: number;
  turn?: number | null;
  purpose?: "generation" | "compaction" | string;
  status?: TrajectoryStatus;
  provider?: string;
  model?: string;
  startedAt?: number | null;
  durationMs?: number | null;
  totalDurationMs?: number | null;
  ttftMs?: number | null;
  generationMs?: number | null;
  throughput?: number | null;
  timingRecorded?: boolean;
  options?: unknown;
  prompt?: {
    system?: unknown;
    tools?: unknown;
    baseRequestId?: string;
    keep?: number;
    messages: readonly unknown[];
    cacheControl?: readonly { path: readonly (string | number)[]; value: unknown }[];
    warnings?: readonly string[];
  };
  contextRequestId?: string;
  source?: unknown;
  systemPrompt?: string;
  tools?: readonly TrajectoryToolDefinition[];
  usage?: TrajectoryUsage;
  cumulativeUsage?: TrajectoryUsage;
  error?: unknown;
  retry?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  resultId?: string;
}

export interface TrajectorySystemSection {
  id?: string;
  content: string;
  previousContent?: string;
  action?: "added" | "updated" | "removed";
}

export interface TrajectoryRecord {
  id: string;
  seq?: number;
  kind: TrajectoryKind;
  turn?: number | null;
  step?: number;
  summary: string;
  group?: string;
  status?: TrajectoryStatus;
  startedAt?: number | null;
  timestampKind?: "start" | "observation";
  resultObservedAt?: number | null;
  idleBefore?: TrajectoryTimeRange;
  durationMs?: number | null;
  ttftMs?: number | null;
  requestId?: string;
  requestNumber?: number;
  requestOnly?: boolean;
  toolChanges?: { added: readonly string[]; removed: readonly string[] };
  callId?: string;
  toolName?: string;
  parentId?: string;
  provider?: string;
  model?: string;
  input?: unknown;
  output?: unknown;
  reasoning?: string;
  sourceBlocks?: readonly TrajectoryContentBlock[];
  outputBlocks?: readonly TrajectoryContentBlock[];
  inputRaw?: string;
  rawOutput?: unknown;
  interrupted?: boolean;
  steering?: boolean;
  error?: { name?: string; code?: string; reason?: string };
  schema?: unknown;
  tools?: readonly TrajectoryToolDefinition[];
  systemSections?: readonly TrajectorySystemSection[];
  previousInput?: unknown;
  previousTools?: readonly TrajectoryToolDefinition[];
  usage?: TrajectoryUsage;
  source?: unknown;
  metadata?: Readonly<Record<string, unknown>>;
}

export interface TrajectorySnapshot {
  readonly records: readonly TrajectoryRecord[];
  readonly requests: readonly TrajectoryRequestDetails[];
}

export type TrajectoryLocale = "en";
export type TrajectoryTheme = "light" | "dark" | "auto" | "host";
export type TrajectoryDurationMode = "actual" | "equal";

export interface TrajectoryTimeRange {
  start: number;
  end: number;
}
