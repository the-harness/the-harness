import {
  CancellationTokenSource,
  Disposable,
  InlineValueEvaluatableExpression,
  InlineValueText,
  InlineValueVariableLookup,
  Range,
  Uri,
  type CancellationToken,
  type Event,
  type InlineValue,
  type InlineValueContext,
  type TextDocumentData,
  type UriComponents,
} from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";
import type { DocumentSelector } from "./languages.ts";

// Extensions supply inline values for a document and stack frame.
export interface InlineValuesProvider {
  onDidChangeInlineValues?: Event<void>;
  provideInlineValues(
    document: TextDocumentData,
    viewPort: Range,
    context: InlineValueContext,
    token: CancellationToken,
  ): InlineValue[] | null | undefined | PromiseLike<InlineValue[] | null | undefined>;
}

function toCommandValue(value: InlineValue): InlineValue {
  if (!Range.isRange(value?.range)) throw new TypeError("Expected an inline value range");
  const range = new Range(value.range.start, value.range.end);
  if (value instanceof InlineValueText) return { range, text: value.text };
  if (value instanceof InlineValueVariableLookup) {
    return { range, variableName: value.variableName, caseSensitiveLookup: value.caseSensitiveLookup };
  }
  if (value instanceof InlineValueEvaluatableExpression) {
    return { range, expression: value.expression };
  }
  throw new TypeError("Unknown inline value type");
}

export function createInlineValuesApi(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
  match: (selector: DocumentSelector, document: TextDocumentData) => number,
) {
  const registrations = new Set<{ selector: DocumentSelector; provider: InlineValuesProvider }>();

  async function executeInlineValueProvider(rawUri: unknown, rawRange: unknown, rawContext: unknown) {
    const uri = rawUri as UriComponents | undefined;
    const context = rawContext as Partial<InlineValueContext> | undefined;
    if (typeof uri?.scheme !== "string" || !Range.isRange(rawRange)) {
      throw new TypeError("Expected a document URI and inline value range");
    }
    if (typeof context?.frameId !== "number" || !Range.isRange(context.stoppedLocation)) {
      throw new TypeError("Expected an inline value context with a frame ID and stopped location");
    }
    const signal = bridge.getRequestSignal?.();
    if (signal?.aborted) return [];
    const source = new CancellationTokenSource();
    const cancel = () => source.cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const document = await openTextDocument(Uri.isUri(uri) ? uri : Uri.from(uri));
      if (source.token.isCancellationRequested) return [];
      const range = Range.of(rawRange);
      const frame = { frameId: context.frameId, stoppedLocation: Range.of(context.stoppedLocation) };
      const ordered = [...registrations]
        .reverse()
        .map((registration) => ({ registration, score: match(registration.selector, document) }))
        .filter(({ score }) => score > 0)
        .sort((left, right) => right.score - left.score);
      const result = await Promise.all(
        ordered.map(async ({ registration }) =>
          registration.provider.provideInlineValues(document, range, frame, source.token),
        ),
      );
      if (source.token.isCancellationRequested) return [];
      return result.flatMap((values, index) =>
        Array.isArray(values) && registrations.has(ordered[index]!.registration)
          ? values.map(toCommandValue)
          : [],
      );
    } finally {
      signal?.removeEventListener("abort", cancel);
      source.dispose();
    }
  }
  bridge.commandHandlers.set("vscode.executeInlineValueProvider", executeInlineValueProvider);

  return {
    registerInlineValuesProvider(
      selector: DocumentSelector,
      provider: InlineValuesProvider,
    ): Disposable {
      const registration = { selector, provider };
      registrations.add(registration);
      return new Disposable(() => registrations.delete(registration));
    },
  };
}
