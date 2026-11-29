import { expect, test } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

test("edits extension SCM commit messages with templates, visibility and read-only state", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-scm-commit-input-"));
  const extensions = join(root, "extensions");
  const extension = join(extensions, "scm");
  await mkdir(extension, { recursive: true });
  await writeFile(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "audit",
      name: "scm",
      version: "1.0.0",
      main: "./index.cjs",
      activationEvents: ["onStartupFinished"],
    }),
  );
  await writeFile(join(extension, "index.cjs"), `
const vscode = require("vscode");

exports.activate = ({ subscriptions }) => {
  const source = vscode.scm.createSourceControl("primary", "Primary repo");
  const secondary = vscode.scm.createSourceControl("secondary", "Secondary repo");
  const commitArgument = {};
  const commits = [];
  source.commitTemplate = "Template subject\\n\\nTemplate body";
  source.inputBox.placeholder = "Message ({0} to commit)";
  source.createResourceGroup("working", "Changes");
  secondary.commitTemplate = "Secondary template";
  source.acceptInputCommand = {
    command: "scmFixture.commit", title: "Commit", arguments: [commitArgument],
  };
  subscriptions.push(
    source,
    secondary,
    vscode.commands.registerCommand("scmFixture.commit", argument => {
      commits.push({ value: source.inputBox.value, originalArgument: argument === commitArgument });
    }),
    vscode.commands.registerCommand("scmFixture.update", patch => {
      if ("template" in patch) source.commitTemplate = patch.template ?? undefined;
      if ("enabled" in patch) source.inputBox.enabled = patch.enabled;
      if ("visible" in patch) source.inputBox.visible = patch.visible;
    }),
    vscode.commands.registerCommand("scmFixture.snapshot", () => ({
      value: source.inputBox.value,
      document: source.inputBox.document.getText(),
      commits,
    })),
  );
};
`);
  const host = await createExtensionHostFixture();
  const session = "vscode-scm-commit-input";
  const invoke = (command: string, ...args: unknown[]) =>
    host.service.executeCommand(session, command, ...args);
  const unlisten = host.service.onMainThreadCall(async (_id, method, args, request) => {
    try {
      if (method.startsWith("scm.")) {
        await page.evaluate(
          async ({ method, args }) => {
            const { dispatchScmCommitInputFixture } = await import(
              "/tests/vscode-scm-commit-input.fixture.ts"
            );
            dispatchScmCommitInputFixture(method, args);
          },
          { method, args },
        );
      }
      host.service.resolveMainCall(request);
    } catch (error) {
      host.service.resolveMainCall(request, undefined, String(error));
    }
  });
  try {
    await page.exposeFunction("invokeScmFixture", (command: string, args: unknown[]) =>
      invoke(command, ...args),
    );
    await page.goto("/tests/vscode-empty.fixture.html");
    const isMac = await page.evaluate(async () => {
      const { openScmCommitInputFixture } = await import("/tests/vscode-scm-commit-input.fixture.ts");
      openScmCommitInputFixture(
        (window as typeof window & {
          invokeScmFixture(command: string, args: unknown[]): Promise<unknown>;
        }).invokeScmFixture,
      );
      return navigator.platform.includes("Mac");
    });
    await host.service.scanExtensions(extensions);
    await host.service.startSession(session, [root], { storageRoot: join(root, "storage") });
    await host.service.activateByEvent(session, "onStartupFinished");

    const source = page.locator(".scm-provider").filter({ hasText: "Primary repo" });
    const input = source.getByRole("textbox");
    const secondary = page.locator(".scm-provider").filter({ hasText: "Secondary repo" });
    await expect(input).toHaveValue("Template subject\n\nTemplate body");
    await expect(secondary.getByRole("textbox")).toHaveValue("Secondary template");
    await expect(input).toHaveAttribute(
      "placeholder",
      `Message (${isMac ? "Cmd" : "Ctrl"}+Enter to commit)`,
    );
    await invoke("scmFixture.update", { template: "Updated template" });
    await expect(input).toHaveValue("Updated template");

    await input.fill("Draft subject");
    await input.press("Enter");
    await input.pressSequentially("Draft body");
    const draft = "Draft subject\nDraft body";
    const snapshot = () => invoke("scmFixture.snapshot");
    await expect.poll(snapshot).toEqual({ value: draft, document: draft, commits: [] });
    await invoke("scmFixture.update", { template: "Replacement template", enabled: false });
    await expect(input).toHaveJSProperty("readOnly", true);
    await input.press("a");
    await input.press("ControlOrMeta+Enter");
    await expect(input).toHaveValue(draft);
    await invoke("scmFixture.update", { enabled: true, visible: false });
    await expect(input).toHaveCount(0);
    await expect(source.getByRole("button", { name: /Changes/ })).toBeVisible();
    await expect(secondary.getByRole("textbox")).toHaveValue("Secondary template");

    await invoke("scmFixture.update", { template: "Newest template", visible: true });
    await expect(input).toHaveValue(draft);
    await input.press("ControlOrMeta+Enter");
    await expect.poll(snapshot).toEqual({
      value: draft,
      document: draft,
      commits: [{ value: draft, originalArgument: true }],
    });

    await input.fill("");
    await invoke("scmFixture.update", { template: "Final template" });
    await expect(input).toHaveValue("Final template");
    await invoke("scmFixture.update", { visible: false });
    await expect(input).toHaveCount(0);
    await invoke("scmFixture.update", { template: "Template while hidden" });
    await invoke("scmFixture.update", { visible: true });
    await expect(input).toHaveValue("Template while hidden");
    await invoke("scmFixture.update", { template: null });
    await expect(input).toHaveValue("");
  } finally {
    unlisten();
    await host.dispose(session);
    await rm(root, { recursive: true, force: true });
  }
});
