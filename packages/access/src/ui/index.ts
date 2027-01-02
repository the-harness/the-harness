import { onServiceInit, optionalInject, trackSetupDependency } from "@harness/di";
import { StateSyncClientService, type StateSyncClient } from "@harness/state-sync";
import {
  computed,
  effectScope,
  onScopeDispose,
  shallowRef,
  toValue,
  type ComputedRef,
  type MaybeRefOrGetter,
} from "reactivity";
import { AccessStateSyncContract } from "../contract.ts";
import {
  AccessAuthority,
  AccessCapability,
  AccessPolicyService,
  AccessResource,
  AccessScope,
} from "../index.ts";

export interface UiAccessServiceOptions {
  readonly initialAuthority?: MaybeRefOrGetter<AccessAuthority | undefined>;
  readonly parent?: UiAccessService;
}

export class UiAccessService {
  private readonly policy = optionalInject(AccessPolicyService) ?? new AccessPolicyService();
  private readonly accessScope = optionalInject(AccessScope);
  private readonly stateSyncClient = optionalInject(StateSyncClientService);
  private readonly stateSync = shallowRef<
    StateSyncClient<typeof AccessStateSyncContract> | undefined
  >(undefined);
  readonly authority: ComputedRef<AccessAuthority>;

  constructor(options: UiAccessServiceOptions = {}) {
    if (this.stateSyncClient !== undefined) {
      onServiceInit(() => {
        const syncScope = effectScope();
        onScopeDispose(() => syncScope.stop());
        syncScope.run(() => {
          this.stateSync.value = this.stateSyncClient!.use(AccessStateSyncContract);
        });
      });
    }

    const { initialAuthority, parent } = options;
    this.authority = computed(() => {
      const synced = this.stateSync.value;
      if (synced?.authority.synced && synced.authority.value !== undefined) {
        return synced.authority.value;
      }
      const scopeResource = this.accessScope?.resource;
      if (parent !== undefined) {
        const base = parent.authority.value;
        return scopeResource !== undefined ? base.enterScope(scopeResource) : base;
      }
      const seeded = initialAuthority !== undefined ? toValue(initialAuthority) : undefined;
      if (seeded !== undefined) {
        return scopeResource !== undefined ? seeded.enterScope(scopeResource) : seeded;
      }
      return AccessAuthority.none();
    });
  }

  can(capability: AccessCapability, resource?: AccessResource): boolean {
    return trackSetupDependency(() =>
      this.policy.can(this.authority.value, capability, resource),
    );
  }
}
