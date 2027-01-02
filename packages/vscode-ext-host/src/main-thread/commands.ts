import { Parser } from "monaco-editor/esm/vs/platform/contextkey/common/contextkey.js";
import type { OsFsPath } from "@harness/fs";
import type { UiCommandsService } from "@harness/ui-commands";
import { Uri, type UriComponents } from "@harness/vscode-types";
import { shallowReactive } from "vue";

function contextValue(value: unknown): unknown {
  if (Uri.isUri(value) || (value && typeof value === "object" && "$mid" in value && value.$mid === 1))
    return Uri.revive(value as UriComponents).toString();
  if (Array.isArray(value)) return value.map(contextValue);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, contextValue(item)]));
  return value;
}

type ClauseError = {
  readonly additionalInfo?: string;
  readonly offset: number;
  readonly lexeme: string;
  readonly message: string;
};

export function createMainThreadCommands(
  commands: Pick<UiCommandsService, "has" | "execute">,
  runEditorAction?: (
    id: "editor.action.sourceAction" | "editor.action.triggerSuggest",
    args?: unknown,
  ) => Promise<void> | undefined,
  resolveOsFsPath?: (uri: Uri) => OsFsPath | undefined,
) {
  const contexts = shallowReactive(new Map<string, unknown>());
  return {
    contexts,
    async execute(command: string, args: unknown[]) {
      if (command === "_validateWhenClauses") {
        return (args[0] as string[]).map((expression) => {
          const parser = new Parser({ regexParsingWithErrorRecovery: false });
          parser.parse(expression);
          // Monaco 0.52 omits the public error getters retained by the VS Code source.
          if (parser._scanner._errors.length) {
            return parser._scanner._errors.map((error: ClauseError) => ({
              errorMessage: error.additionalInfo
                ? `Unexpected token. Hint: ${error.additionalInfo}`
                : "Unexpected token.",
              offset: error.offset,
              length: error.lexeme.length,
            }));
          }
          return parser._parsingErrors.map((error: ClauseError) => ({
            errorMessage: error.additionalInfo
              ? `${error.message}. ${error.additionalInfo}`
              : error.message,
            offset: error.offset,
            length: error.lexeme.length,
          }));
        });
      }
      if (command === "setContext") {
        const [key, value] = args;
        if (typeof key !== "string") throw new TypeError("Context key must be a string");
        if (value === undefined) contexts.delete(key);
        else contexts.set(key, contextValue(value));
        return;
      }
      if (command === "workbench.action.quickOpen") {
        return await commands.execute("harness.quickOpen", ...args);
      }
      if (command === "editor.action.sourceAction" || command === "editor.action.triggerSuggest")
        return await runEditorAction?.(command, args[0]);
      if (commands.has(command)) return await commands.execute(command, ...args);
      if (command === "revealInExplorer") {
        const resource = Uri.from(args[0] as UriComponents);
        const target = resolveOsFsPath?.(resource);
        if (!target) return false;
        return await commands.execute("files.reveal", target);
      }
      if (command === "workbench.getCodeExchangeProxyEndpoints") {
        // Without a code-exchange proxy, VS Code returns undefined so auth extensions use their default redirect endpoint.
        return undefined;
      }
      if (command === "_workbench.whenAccountPolicySettled") {
        // Without a managed-account policy source, the local Harness gate is inactive and has no pending initialization.
        return;
      }
      if (command === "_chat.editSessions.accept") {
        // Harness agent edits are applied directly; there are no deferred chat editing sessions to accept.
        return;
      }
      if (command === "_aiEdits.hasAiContributions") return false;
      if (
        command === "_aiEdits.clearAiContributions" ||
        command === "_aiEdits.clearAllAiContributions"
      ) {
        // VS Code also supplies these fallbacks while AI contribution tracking is inactive.
        return;
      }
      throw new Error(`Command '${command}' not found`);
    },
  };
}
