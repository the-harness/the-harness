import type { Message } from "@harness/llm";

export class ConstructContext {
  private readonly batches: (readonly Message[])[] = [];
  private _done = false;

  get done(): boolean {
    return this._done;
  }

  prepend(messages: readonly Message[]): void {
    if (!this._done) this.batches.unshift(messages);
  }

  complete(
    messages: readonly Message[],
    transformTail?: (tail: Message[]) => readonly Message[],
  ): void {
    if (this._done) return;
    this._done = true;
    if (transformTail) {
      const tail = transformTail(this.batches.flat());
      this.batches.splice(0, this.batches.length, tail);
    }
    this.batches.unshift(messages);
  }

  toMessages(): Message[] {
    return this.batches.flat();
  }
}
