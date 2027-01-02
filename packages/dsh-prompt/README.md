```ts
interface DshPromptOptions {
  readonly personaPrefix?: string;
  readonly personaSuffix?: string;
  readonly sandboxMode?: DshSandboxMode;
  readonly approvalPolicy?: DshApprovalPolicy;
  readonly maxActiveSubagents?: number;
  readonly blockedAfterConsecutiveRounds?: number;
}

class DshPromptService {
  constructor(options?: DshPromptOptions);
  renderSystemPrompt(): string;
  buildRuntimeContext(initial: boolean): UserMessage;
  buildSkillCatalog(isUpdate: boolean, removed?: boolean): UserMessage | undefined;
  onFileTouch(path: string): void;
  onToolCall(name: string, args: unknown): string | undefined;
  onPrepareMessages(history: readonly Message[]): void;
}

// ./setups
const useDshSkillRoots: () => void; // registers DSH user and project skill roots on SkillsService
const useDshFileTouchInstructionHook: () => void; // wires DshPromptService.onFileTouch into DshFileObservationService.hooks.fileTouch
const useDshRepeatToolReminderHook: () => void; // wires DshPromptService.onToolCall into AgentLoop.hooks.handleOutput
const useDshRuntimeContextSource: () => void; // registers dsh:runtime-context on ContextInjectionService
const useDshSkillCatalogSource: () => void; // registers dsh:skill-catalog on ContextInjectionService
const useDshCompactionSystemPrompt: () => void; // supplies the rendered system prompt to DshCompactionService.hooks.systemPrompt
const useDshPromptPrepareMessagesHook: () => void; // wires DshPromptService.onPrepareMessages into ModelInput.hooks.build
```
