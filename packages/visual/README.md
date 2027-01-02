```ts
interface VisualDocument {
  readonly path: string;
  readonly title: string;
  readonly html: string;
}

const VisualRpcContract: {
  readFile: RpcEndpoint<{ readonly path: string }, VisualDocument>;
};

class VisualService {
  readFile(inputPath: string, signal?: AbortSignal): Promise<VisualDocument>;
}

// ./setups
const useVisualRpcHandlers: () => void; // registers VisualRpcContract handlers
const useVisualSkill: () => void; // registers the builtin visualize skill

// ./ui
class UiVisualService {
  readFile(path: string, sessionId?: SessionId, force?: boolean): Promise<VisualDocument>;
}
const VisualCard: Component<{ readonly path?: string; readonly inlineHtml?: string }>;
const VisualBlockContribution: Component<{ readonly path?: string; readonly html?: string; readonly loading: boolean }>;

// ./workbench
const useVisualWorkbench: () => void; // registers VisualBlockContribution into MarkdownVisualSlot
```
