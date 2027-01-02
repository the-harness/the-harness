```ts
interface PiPromptOptions {
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly readSections?: () => Readonly<Record<string, string>>;
  readonly automaticPromptUpdates?: boolean;
}

class PiPromptService {
  constructor(options?: PiPromptOptions);
  readSections(): Readonly<Record<string, string>>; // Read current Pi system prompt sections from cwd, tools, AGENTS.md, and skills
  prepare(messages: readonly Message[]): readonly SystemMessage[]; // Diff current sections against history and emit SystemMessage updates
  resolveCompactionBudget(): number | undefined; // Compute Pi compaction token budget from current model context window
  onPrepareMessages(history: readonly Message[], next: (history: readonly Message[]) => Promise<readonly Message[]>): Promise<readonly Message[]>; // Sync Pi system prompt updates and filter legacy prompt messages
  onCompact(input: CompactionInput, next: (input: CompactionInput) => Promise<readonly Message[]>): Promise<readonly Message[]>; // Filter legacy Pi prompt messages during compaction
}

function createPiPromptSection(sectionId: string, text?: string): SystemMessage; // Create or retract a section managed by the Pi preset

// @harness/pi-prompt/setups
const usePiAgentsMdSearchDir: () => void; // Register ~/.pi/agent search dir on AgentsMdService
const usePiUserSkillsRoot: () => void; // Register ~/.pi/agent/skills root on SkillsService
const usePiProjectSkillsRoot: () => void; // Register <cwd>/.pi/skills root on SkillsService
const usePiPromptPrepareMessagesHook: () => void; // Wire PiPromptService.onPrepareMessages into ModelInput.hooks.build
const usePiCompactionBudgetHook: () => void; // Supply PiPromptService.resolveCompactionBudget to PiCompactionService.hooks.maxTokens
const usePiLegacyPromptCompactionFilterHook: () => void; // Wire PiPromptService.onCompact into PiCompactionService.hooks.compact
```
