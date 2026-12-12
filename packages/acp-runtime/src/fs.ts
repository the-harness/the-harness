import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import type {
  ReadTextFileRequest,
  ReadTextFileResponse,
  WriteTextFileRequest,
  WriteTextFileResponse,
} from "@agentclientprotocol/sdk";

function resolveAgentPath(filePath: string, cwd: string): string {
  return isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
}

export async function readAcpTextFile(
  params: ReadTextFileRequest,
  cwd: string,
): Promise<ReadTextFileResponse> {
  const fullPath = resolveAgentPath(params.path, cwd);
  const raw = await readFile(fullPath, "utf8");
  const startLine = params.line != null && params.line > 0 ? params.line : 1;
  const limit = params.limit != null && params.limit >= 0 ? params.limit : undefined;
  if (startLine === 1 && limit === undefined) {
    return { content: raw };
  }
  const lines = raw.split(/\r?\n/);
  const startIdx = startLine - 1;
  const endIdx = limit === undefined ? lines.length : startIdx + limit;
  return { content: lines.slice(startIdx, endIdx).join("\n") };
}

export async function writeAcpTextFile(
  params: WriteTextFileRequest,
  cwd: string,
): Promise<WriteTextFileResponse> {
  const fullPath = resolveAgentPath(params.path, cwd);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, params.content, "utf8");
  return {};
}
