interface BashCapabilities {
  bash(
    command: string,
    options?: { timeout?: number },
  ): Promise<{ exitCode: number; output: string; truncated: boolean; fullOutputPath?: string }>;
}
