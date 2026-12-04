import { computed, ref, shallowRef, watch } from "vue";
import { inject } from "@harness/di";
import {
  McpContract,
  McpStateSyncContract,
  type McpPromptInfo,
  type McpResourceInfo,
  type McpServerSnapshot,
  type McpTestResult,
  type SaveMcpServer,
  type TestMcpServer,
} from "../contract.ts";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiNotificationService } from "@harness/ui-notifications";

export class UiMcpService {
  private readonly rpc = inject(RpcClientService).use(McpContract);
  private readonly revision = inject(StateSyncClientService).use(McpStateSyncContract).revision;
  private readonly notifications = inject(UiNotificationService);

  readonly servers = shallowRef<readonly McpServerSnapshot[]>([]);
  readonly loading = ref(false);
  readonly loaded = ref(false);
  readonly error = ref("");
  readonly busyIds = shallowRef<ReadonlySet<string>>(new Set());

  readonly connectedCount = computed(
    () => this.servers.value.filter((server) => server.status === "connected").length,
  );
  readonly enabledCount = computed(
    () => this.servers.value.filter((server) => server.enabled).length,
  );
  readonly needsAuthCount = computed(
    () => this.servers.value.filter((server) => server.status === "needs_auth").length,
  );

  private listSeq = 0;

  constructor() {
    watch(
      () => this.revision.value,
      () => {
        void this.refresh();
      },
      { immediate: true },
    );
  }

  private setBusy(id: string, busy: boolean): void {
    const next = new Set(this.busyIds.value);
    if (busy) next.add(id);
    else next.delete(id);
    this.busyIds.value = next;
  }

  async refresh(): Promise<void> {
    const seq = ++this.listSeq;
    this.loading.value = true;
    this.error.value = "";
    try {
      const list = await this.rpc.list();
      if (seq !== this.listSeq) return;
      this.servers.value = list;
      this.loaded.value = true;
    } catch (cause) {
      if (seq === this.listSeq) {
        this.error.value = cause instanceof Error ? cause.message : String(cause);
      }
    } finally {
      if (seq === this.listSeq) {
        this.loading.value = false;
      }
    }
  }

  async save(input: SaveMcpServer): Promise<McpServerSnapshot> {
    const saved = await this.rpc.save(input);
    await this.refresh();
    return saved;
  }

  async remove(id: string, revision: string): Promise<void> {
    await this.rpc.remove({ id, revision });
    await this.refresh();
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    this.setBusy(id, true);
    try {
      await this.rpc.setEnabled({ id, enabled });
      await this.refresh();
    } catch (cause) {
      this.notifications.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      this.setBusy(id, false);
    }
  }

  async connect(id: string): Promise<void> {
    this.setBusy(id, true);
    try {
      await this.rpc.connect({ id });
      await this.refresh();
    } finally {
      this.setBusy(id, false);
    }
  }

  async disconnect(id: string): Promise<void> {
    this.setBusy(id, true);
    try {
      await this.rpc.disconnect({ id });
      await this.refresh();
    } finally {
      this.setBusy(id, false);
    }
  }

  async reconnect(id: string): Promise<void> {
    this.setBusy(id, true);
    try {
      await this.rpc.reconnect({ id });
      await this.refresh();
    } finally {
      this.setBusy(id, false);
    }
  }

  async test(input: TestMcpServer): Promise<McpTestResult> {
    return this.rpc.test(input);
  }

  async beginOAuth(id: string): Promise<void> {
    this.setBusy(id, true);
    try {
      const result = await this.rpc.beginOAuth({ id });
      if (result.alreadyConnected) {
        this.notifications.success("MCP server authorized");
      } else if (result.authUrl) {
        window.open(result.authUrl, "_blank", "noopener");
        this.notifications.info("Complete authorization in the opened browser tab.");
      }
      await this.refresh();
    } catch (cause) {
      this.notifications.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      this.setBusy(id, false);
    }
  }

  async cancelOAuth(id: string): Promise<void> {
    await this.rpc.cancelOAuth({ id });
    await this.refresh();
  }

  async signOutOAuth(id: string): Promise<void> {
    this.setBusy(id, true);
    try {
      await this.rpc.signOutOAuth({ id });
      await this.refresh();
      this.notifications.info("Signed out of MCP server");
    } finally {
      this.setBusy(id, false);
    }
  }

  async listResources(id: string): Promise<readonly McpResourceInfo[]> {
    return this.rpc.listResources({ id });
  }

  async listPrompts(id: string): Promise<readonly McpPromptInfo[]> {
    return this.rpc.listPrompts({ id });
  }
}
