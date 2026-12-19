```ts
class AcpClientTerminals {
  create(params: CreateTerminalRequest): Promise<CreateTerminalResponse>;
  output(params: TerminalOutputRequest): Promise<TerminalOutputResponse>;
  waitForExit(params: WaitForTerminalExitRequest): Promise<WaitForTerminalExitResponse>;
  kill(params: KillTerminalCommandRequest): Promise<KillTerminalCommandResponse>;
  release(params: ReleaseTerminalRequest): Promise<ReleaseTerminalResponse>;
  dispose(): void;
}
```
