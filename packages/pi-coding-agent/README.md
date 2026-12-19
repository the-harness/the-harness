```ts
interface PiCodingAgentOptions {
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
}

class PiCodingAgentPreset extends AgentPreset {
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  setup(
    readSections?: () => Readonly<Record<string, string>>,
    options?: {
      readonly automaticPromptUpdates?: boolean;
      readonly registerTools?: boolean; // Registers built-in Pi tools and MCP by default; when false, caller assembles tools via useTool
    },
  ): (messages: readonly Message[]) => readonly SystemMessage[]; // When automatic updates are disabled, caller commits returned SP changes
}

function createPiPromptSection(sectionId: string, text?: string): SystemMessage; // Create or retract a section managed by the Pi preset

const usePiCodingAgentPreset: (options?: PiCodingAgentOptions) => void; // @harness/pi-coding-agent/setups: register pi-coding-agent preset in AgentPresetRegistry within current EffectScope
```
