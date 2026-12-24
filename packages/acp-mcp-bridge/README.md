```ts
interface AcpMcpBridgeOptions {
  readonly name?: string;
  readonly filter?: (tool: ToolDefinition) => boolean;
}

class AcpMcpBridgeService {
  constructor(options?: AcpMcpBridgeOptions);
  readonly name: string;
  readonly url: string | undefined;
  ensureStarted(): Promise<string>; // Start local Streamable HTTP MCP server on 127.0.0.1
  toMcpServer(capabilities?: McpCapabilities): Promise<McpServer>; // Return http McpServer when supported, otherwise stdio bridge
  dispose(): Promise<void>;
}
```
