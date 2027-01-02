import { SessionAccessResource, SessionPromptCapability } from "@harness/session-manager/access";
import { UiAccessService } from "@harness/access/ui";
import { inject, optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService } from "@harness/state-sync";
import type { VariantConstructor } from "@harness/variants";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  type ComputedRef,
} from "reactivity";
import {
  DEFAULT_SESSION_ICON,
  SessionStatus,
  SessionStatusRpcContract,
  SessionStatusStateSyncContract,
  type SessionStatusView,
} from "./variants.ts";

export type { SessionStatusView };

export type SessionStatusPresenter<T extends SessionStatus = SessionStatus> =
  | SessionStatusView
  | ((status: T) => SessionStatusView);

const defaultSessionStatusView: SessionStatusView = {
  icon: DEFAULT_SESSION_ICON,
};

export class UiSessionStatusService {
  private readonly sync = inject(StateSyncClientService).use(SessionStatusStateSyncContract);
  private readonly rpc = optionalInject(RpcClientService)?.use(SessionStatusRpcContract);
  private readonly access = optionalInject(UiAccessService);
  private readonly presenters = shallowReactive(
    new Map<VariantConstructor<any>, { presenter: SessionStatusPresenter<any> }>(),
  );

  readonly active: ComputedRef<ReadonlyMap<SessionId, SessionStatus>> = computed(
    () => this.sync.active.items as ReadonlyMap<SessionId, SessionStatus>,
  );

  get(sessionId: SessionId): SessionStatus | undefined {
    return this.sync.active.get(sessionId);
  }

  acknowledge(sessionId: SessionId): void {
    if (
      this.access !== undefined &&
      !this.access.can(SessionPromptCapability.create(), SessionAccessResource.create({ sessionId }))
    ) {
      return;
    }
    void this.rpc?.acknowledge({ sessionId }).catch(() => undefined);
  }

  usePresenter<T extends SessionStatus>(
    ctor: VariantConstructor<T>,
    presenter: SessionStatusPresenter<T>,
  ): void {
    if (!getCurrentScope()?.active) {
      throw new Error("usePresenter() requires an active EffectScope");
    }
    const registration = { presenter };
    onScopeDispose(() => {
      if (this.presenters.get(ctor) === registration) {
        this.presenters.delete(ctor);
      }
    });
    this.presenters.set(ctor, registration);
  }

  present(sessionIdOrStatus: SessionId | SessionStatus | undefined): SessionStatusView {
    const status =
      typeof sessionIdOrStatus === "string" ? this.get(sessionIdOrStatus) : sessionIdOrStatus;
    if (status === undefined) return defaultSessionStatusView;
    const presenter = this.presenters.get(status.constructor as VariantConstructor<any>)?.presenter;
    if (presenter !== undefined) {
      return typeof presenter === "function" ? presenter(status) : presenter;
    }
    return status.present();
  }
}

export * from "./variants.ts";
