interface FsReadCapabilities {
  inspectFile(path: string, options?: { offset?: number; limit?: number }): Promise<void>;
  readFile(path: string, encoding?: BufferEncoding): Promise<Uint8Array | string>;
  glob(pattern: string, options?: { path?: string; limit?: number }): Promise<string[]>;
  grep(
    pattern: string,
    options?: { path?: string; include?: string; limit?: number },
  ): Promise<{ path: string; line: number; text: string }[]>;
  ls(path?: string, options?: { limit?: number }): Promise<string[]>;
}

interface FsWriteCapabilities {
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  editFile(
    path: string,
    oldString: string,
    newString: string,
    options?: { replaceAll?: boolean },
  ): Promise<void>;
}
