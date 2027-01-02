import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { sanitizeExecutorToolPrefix } from "../../packages/executor-manager/src/contract.ts";

const uiDir = resolve(import.meta.dirname, "../../packages/executor-manager/src/ui");

describe("executor-manager ui browser safety", () => {
  it("does not import backend entrypoint or node builtins from src/ui", () => {
    const files = readdirSync(uiDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(join(uiDir, file), "utf8");
      expect(source, `${file} must not import backend ../index.ts`).not.toMatch(
        /from\s+["']\.\.\/index(?:\.ts)?["']/,
      );
      expect(source, `${file} must not import @harness/cwd`).not.toMatch(
        /from\s+["']@harness\/cwd["']/,
      );
      expect(source, `${file} must not import node:* builtins`).not.toMatch(
        /from\s+["']node:[^"']+["']/,
      );
    }
  });

  it("exports sanitizeExecutorToolPrefix from browser-safe contract", () => {
    expect(sanitizeExecutorToolPrefix("ssh:prod-box.example.com")).toBe("prod-box_example_com");
    expect(sanitizeExecutorToolPrefix("  ___  ")).toBe("executor");
  });
});
