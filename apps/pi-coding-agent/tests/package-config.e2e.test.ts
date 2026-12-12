import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

describe("Pi package config parity", () => {
  let temp: string;
  let cli: string;

  beforeAll(() => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    temp = mkdtempSync(join(artifacts, "pi-package-config-"));
    cli = process.env.HARNESS_PI_TEST_CLI ?? join(temp, "dist", "cli.js");
    if (!process.env.HARNESS_PI_TEST_CLI) {
      symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
      execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", join(temp, "dist")]);
    }
  }, 60_000);

  afterAll(() => rmSync(temp, { recursive: true, force: true }));

  function runConfig(directory: string, input: string) {
    const home = join(directory, "home");
    mkdirSync(home, { recursive: true });
    return new Promise<{ output: string; errors: string; code: number | null }>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "config", "--approve"], {
        cwd: directory,
        env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: join(directory, "agent"), PI_OFFLINE: "1" },
        stdio: "pipe",
      });
      let output = "";
      let errors = "";
      let sent = false;
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`config did not close: ${output}\n${errors}`));
      }, 15_000);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        if (!sent && output.includes("tool-search")) {
          sent = true;
          child.stdin.write(input);
        }
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { errors += chunk; });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => {
        clearTimeout(timeout);
        resolve({ output: stripVTControlCharacters(output), errors, code });
      });
    });
  }

  it("PI-062 lists and persists all four built-in extension switches", async () => {
    const directory = join(temp, "builtins");
    const agent = join(directory, "agent");
    mkdirSync(agent, { recursive: true });
    writeFileSync(join(agent, "settings.json"), "{}\n");

    const result = await runConfig(directory, " \x1b");
    expect(result).toMatchObject({ code: 0, errors: "" });
    expect(result.output).toContain("Built-in");
    expect(result.output).toContain("Extensions");
    for (const name of ["codemode", "llama.cpp", "mcp", "tool-search"])
      expect(result.output).toContain(`[x] ${name}`);
    expect(JSON.parse(readFileSync(join(agent, "settings.json"), "utf8"))).toMatchObject({
      extensions: ["-builtin:codemode"],
    });
    const reopened = await runConfig(directory, "\x1b");
    expect(reopened.code).toBe(0);
    expect(reopened.output).toContain("[ ] codemode");
  }, 40_000);

  it("PI-063 falls back from a theme missing a required color before rendering config", async () => {
    const directory = join(temp, "invalid-theme");
    const agent = join(directory, "agent");
    mkdirSync(join(agent, "themes"), { recursive: true });
    const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
    const theme = JSON.parse(readFileSync(new URL("modes/interactive/theme/dark.json", sdk), "utf8"));
    theme.name = "incomplete";
    delete theme.colors.border;
    writeFileSync(join(agent, "themes", "incomplete.json"), JSON.stringify(theme));
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "incomplete" }));

    const result = await runConfig(directory, "\x1b");
    expect(result).toMatchObject({ code: 0, errors: "" });
    expect(result.output).toContain("Global Resources");
    expect(result.output).not.toContain("Unknown theme color");
  }, 20_000);
});
