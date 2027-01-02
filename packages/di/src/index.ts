export {
  createDescriptor,
  Descriptor,
  isBaseServiceIdentifier,
  type AbstractServiceConstructor,
  type ServiceConstructor,
  type ServiceIdentifier,
} from "./descriptors.ts";
export {
  inject,
  InstantiationService,
  optionalInject,
  withoutInjectionContext,
  type ServiceEntries,
  type ServiceEntry,
} from "./instantiation.ts";
export { onServiceInit } from "./init.ts";
export { OrderedList, OrderedMap } from "./ordered.ts";
export { CurrentScope, CyclicDependencyError, Scope, type ScopeOptions } from "./scope.ts";
export { defineSetup, useServices, useSetup, useSetupOverride } from "./setup.ts";
export { trackSetupDependency } from "./tracking.ts";
export { replaceService } from "./updates.ts";
