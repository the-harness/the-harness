```ts
interface KimiPromptOptions {
  readonly productName?: string;
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly isSubagent?: boolean;
  readonly profile?: KimiAgentProfile;
  readonly allowTool?: (name: string) => boolean;
}

class KimiPromptService {
  constructor(options?: KimiPromptOptions);
  buildPromptMessage(): SystemMessage;
  collectReminders(history: readonly Message[]): readonly Message[];
}

// ./setups
const useKimiUserSkillsRoot: () => void; // registers ~/.kimi/skills on SkillsService
const useKimiProjectSkillsRoots: () => void; // registers <projectRoot>/.agents/skills and <projectRoot>/.kimi/skills on SkillsService
const useKimiSystemPromptSource: () => void; // registers kimi-coding-agent:prompt on ContextInjectionService
const useKimiPromptRemindersHook: () => void; // injects date and todo-stale reminders on AgentLoop.hooks.prepareMessages
```
