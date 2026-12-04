import type { SessionForkOptions } from "../types.ts";

export class UiSessionForkService {
  private readonly creators = new Map<string, (options?: SessionForkOptions) => Promise<boolean>>();

  registerCreator(sessionId: string, fork: (options?: SessionForkOptions) => Promise<boolean>): () => void {
    this.creators.set(sessionId, fork);
    return () => {
      if (this.creators.get(sessionId) === fork) this.creators.delete(sessionId);
    };
  }

  fork(sessionId: string, options?: SessionForkOptions): Promise<boolean> {
    return this.creators.get(sessionId)?.(options) ?? Promise.resolve(false);
  }
}
