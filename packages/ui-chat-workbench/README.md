```ts
class WelcomeTabDescriptor extends TabDescriptor {}

class ChatTabDescriptor extends TabDescriptor {
  readonly sessionId: SessionId;
  readonly title?: string;
  readonly sidechat?: boolean;
}

function openChatTab(tabs: UiTabsService, titles: UiSessionTitleService, session: { id: SessionId; title?: string; sidechat?: boolean }, options?: OpenTabOptions): void;
const useCoreChatServices: () => void; // Register per-session chat services, eviction retention, archive disposal, and status acknowledgement on UiChatManagerService
const useNewConversationCommand: () => void; // Register mod+n keybinding and New conversation command via UiSessionLauncherService
const useChatReleaseToolsKeybinding: () => void; // Register mod+b keybinding to release pending tool calls in the active chat
const useChatWelcomeView: () => void; // Register welcome primary view
const useChatTabRenderer: () => void; // Register ChatTabDescriptor tab renderer (both primary and regular chat tabs)
const useChatTabTitleSync: () => void; // Sync session tab titles
const useChatStartupRestore: () => void; // Restore active session primary view on startup
const useChatWorkspaceSync: () => void; // Sync active workspace from primary view session
const useSessionWorkspaceRoots: () => void; // Extend UiWorkspaceManagerService.hooks.activeContext from active UiSessionManagerService session
const useChatSlashCommands: () => void; // Register built-in and skill slash commands
const useChatSessionOpenTabHook: () => void; // Handle session tab open action
const useChatSessionOpenHook: () => void; // Handle session primary view open action
const useChatSidechatCleanup: () => void; // Close unrelated sidechat tabs when primary session switches
const useChatSessionRemoveHook: () => void; // Clean up tabs and primary view on session removal
const useChatSessionArchiveHook: () => void; // Clean up tabs and primary view on session archive
const useConversationStatusBar: () => void; // Register Conversation Activity status bar widget
const useChatEmptyWorkspaceContext: () => void; // Contribute workspace row to ChatEmptyContextSlot
```
