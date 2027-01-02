```ts
interface CodexPromptOptions extends Omit<CodexSystemPromptOptions, "skills"> {
  readonly includeEnvironmentContext?: boolean;
  readonly includeEnvironmentContextTime?: boolean;
  readonly projectDocMaxBytes?: number;
  readonly automaticPromptUpdates?: boolean;
  readonly autoCompactTokenLimit?: number;
}

class CodexPromptService {
  constructor(options?: CodexPromptOptions);
  renderBaseInstructions(): string;
  resolveMaxActiveTokens(): number | undefined;
  buildAgentsMdFragment(mode?: CodexAgentsMdMode): UserMessage | undefined;
  buildEnvironmentContextFragment(): UserMessage;
  onPrepareMessages(history: readonly Message[], next: (history: readonly Message[]) => Promise<readonly Message[]>): Promise<readonly Message[]>;
}

// ./setups
const useCodexAgentsMdSearchDir: () => void; // registers ~/.codex on AgentsMdService
const useCodexUserSkillsRoot: () => void; // registers ~/.codex/skills on SkillsService
const useCodexAgentsMdContextSource: () => void; // registers codex:fragment:agents_md on ContextInjectionService
const useCodexEnvironmentContextSource: () => void; // registers codex:fragment:environment_context on ContextInjectionService
const useCodexCompactionPromptHooks: () => void; // supplies base instructions and the auto-compaction threshold to CodexCompactionService.hooks
const useCodexPromptPrepareMessagesHook: () => void; // wires CodexPromptService.onPrepareMessages into ModelInput.hooks.build
```
