import { inject, optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { SessionTitleRpcContract } from "./contract.ts";
import { sessionTitleField } from "./types.ts";

export { SessionTitleRpcContract } from "./contract.ts";
export { sessionTitleField } from "./types.ts";

export class UiSessionTitleService {
  private readonly digests = inject(UiSessionDigestService);
  private readonly sessions = optionalInject(UiSessionManagerService);
  private readonly titleRpc = optionalInject(RpcClientService)?.use(SessionTitleRpcContract);

  title(id: SessionId): string {
    return (
      this.digests.get(id).get(sessionTitleField) ?? this.digests.label(id) ?? "New conversation"
    );
  }

  rename(id: SessionId, title: string): Promise<void> {
    if (!title.trim()) return Promise.resolve();
    const request = Promise.resolve(this.sessions?.waitCreated(id)).then(() =>
      this.titleRpc?.rename({ id, title }),
    );
    void request.catch((error: unknown) => console.error(error));
    return request;
  }
}
