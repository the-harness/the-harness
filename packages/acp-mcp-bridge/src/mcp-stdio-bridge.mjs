import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const url = process.argv[2];
const token = process.env.HARNESS_INTERNAL_MCP_TOKEN;

if (!url) {
  process.stderr.write("Missing MCP bridge URL argument\n");
  process.exit(1);
}

const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
const httpTransport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: headers ? { headers } : undefined,
});
const stdioTransport = new StdioServerTransport();

stdioTransport.onmessage = (message) => {
  void httpTransport.send(message).catch((error) => {
    process.stderr.write(`MCP stdio bridge send error: ${String(error)}\n`);
  });
};

httpTransport.onmessage = (message) => {
  void stdioTransport.send(message).catch((error) => {
    process.stderr.write(`MCP stdio bridge reply error: ${String(error)}\n`);
  });
};

httpTransport.onerror = (error) => {
  process.stderr.write(`MCP stdio bridge HTTP error: ${String(error)}\n`);
};

stdioTransport.onerror = (error) => {
  process.stderr.write(`MCP stdio bridge stdio error: ${String(error)}\n`);
};

stdioTransport.onclose = () => {
  void httpTransport.close().finally(() => process.exit(0));
};

await httpTransport.start();
await stdioTransport.start();
