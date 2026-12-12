```ts
class ChatTabDescriptor extends TabDescriptor {
  readonly sessionId: SessionId;
  readonly title?: string;
  readonly sidechat?: boolean;
}

function openChatTab(tabs: UiTabsService, rootSessions: UiSessionsService, session: { id: SessionId; title?: string; sidechat?: boolean }, options?: OpenTabOptions): void;
function createModelMenu(selection: Pick<SessionModelSelection, "models" | "model">): Menu<void, "models">; // Build model selection menu from the given selection view
const useChatWelcomeView: () => void; // Register welcome primary view
const useChatTabRenderer: () => void; // Register ChatTabDescriptor tab renderer
const useChatPrimaryView: () => void; // Register session primary view
const useChatTabTitleSync: () => void; // Sync session tab titles
const useChatStartupRestore: () => void; // Restore active session primary view on startup
const useChatWorkspaceSync: () => void; // Sync active workspace from primary view session
const useChatSlashCommands: () => void; // Register built-in and skill slash commands
const useChatSessionOpenTabHook: () => void; // Handle session tab open action
const useChatSessionOpenHook: () => void; // Handle session primary view open action
const useChatSidechatCleanup: () => void; // Close unrelated sidechat tabs when primary session switches
const useChatSessionRemoveHook: () => void; // Clean up tabs and primary view on session removal
const useChatSessionArchiveHook: () => void; // Clean up tabs and primary view on session archive
```
