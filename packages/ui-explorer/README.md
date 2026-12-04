```ts
class UiExplorerService {
  revealFile(path: string): Promise<boolean>; // 展开并选中当前工作区的已有文件；不打开编辑器，工作区外或不存在返回 false
}

// 原生命令 files.reveal(path: string): Promise<boolean> 转接 revealFile。
const FilesPanel: Component;
const SessionsPanel: Component;
const WorkspacePanel: Component;

function useWorkspaceWorkbench(): void; // 注册 Explorer 面板、Workspace 主槽位视图与新建工作区命令
function useSessionsWorkbench(): void; // 注册 Conversations 面板
```
