```ts
interface AgentsMdFile {
  readonly path: string;
  readonly content: string;
}

class AgentsMdService {
  useSearchDir(dir: string): void; // adds an extra search directory in the current EffectScope, checked before cwd ancestors in live registration order
  discover(cwd?: string): AgentsMdFile[]; // discovers and reads AGENTS.override.md / AGENTS.md / CLAUDE.md from extra dirs and cwd ancestors
}
```
