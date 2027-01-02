```ts
class PtcSnippetFsPath extends FsPath {
  readonly path: string;
  readonly sessionId?: SessionId;
  join(...segments: readonly string[]): PtcSnippetFsPath;
}

class PtcSnippetsService {
  readonly sessionId: SessionId;
}

// ./setups
const usePtcSnippetsServices: () => void; // provides PtcSnippetsService
const usePtcSnippetsProvider: () => void; // registers PtcSnippetFsPath provider on FsService
const usePtcSnippetsNamespace: () => void; // registers PtcSnippets namespace (FS + import) and its FsProvider
```
