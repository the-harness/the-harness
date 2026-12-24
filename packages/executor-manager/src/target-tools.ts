import { OsFsPath, type FsExecutorId } from "@harness/fs";
import type { HarnessIdentityService } from "@harness/harness-identity";
import { MessageMeta, ToolResultMessage, type ToolDeclaration } from "@harness/llm";
import { ToolCallService, type ToolDefinition } from "@harness/tool-call";
import { effectScope, onScopeDispose, type EffectScope } from "reactivity";
import type { RemoteExecutorId } from "./contract.ts";
import { ToolExecutionTargetField, type ToolExecutionTarget } from "./tool-target.ts";

export type TargetResolver = () => ToolExecutionTarget | undefined;

export interface ToolTargetRegistry {
  readonly byToolName: Map<string, TargetResolver>;
  readonly fallbacks: TargetResolver[];
  hookScope?: EffectScope;
  refs: number;
}

const REGISTRY_KEY = "harness:executor-manager:tool-target-registries";
const registries: WeakMap<ToolCallService, ToolTargetRegistry> =
  import.meta.hot?.data[REGISTRY_KEY] ?? new WeakMap();
if (import.meta.hot) import.meta.hot.data[REGISTRY_KEY] = registries;

export function buildToolExecutionTarget(
  identity: HarnessIdentityService | undefined,
  rawCwd: string | undefined,
  executorId?: RemoteExecutorId | "local",
  extra?: { readonly toolName?: string; readonly prefix?: string },
): ToolExecutionTarget | undefined {
  if (!identity || !rawCwd) return undefined;
  let cwd: OsFsPath;
  try {
    cwd = OsFsPath.create({
      harnessId: identity.id,
      ...(executorId && executorId !== "local" ? { executorId: executorId as FsExecutorId } : {}),
      path: rawCwd,
    });
  } catch {
    return undefined;
  }
  return {
    cwd,
    ...(extra?.toolName !== undefined ? { toolName: extra.toolName } : {}),
    ...(extra?.prefix !== undefined ? { prefix: extra.prefix } : {}),
  };
}

export function stampToolResultTarget(
  result: ToolResultMessage,
  target: ToolExecutionTarget,
): ToolResultMessage {
  return ToolResultMessage.create({
    id: result.id,
    toolCallId: result.toolCallId,
    toolName: result.toolName,
    content: result.content,
    ...(result.isError !== undefined ? { isError: result.isError } : {}),
    ...(result.pending !== undefined ? { pending: result.pending } : {}),
    meta: new MessageMeta(result.meta).set(ToolExecutionTargetField, target),
  });
}

export function useToolTargetRegistry(toolCall: ToolCallService): ToolTargetRegistry {
  let registry = registries.get(toolCall);
  if (!registry) {
    registry = { byToolName: new Map(), fallbacks: [], refs: 0 };
    registries.set(toolCall, registry);
  }
  registry.refs++;
  if (!registry.hookScope) {
    const scope = effectScope(true);
    registry.hookScope = scope;
    const activeRegistry = registry;
    scope.run(() => {
      toolCall.hooks.execute.use(async (input, next) => {
        const result = await next(input);
        if (result.meta.has(ToolExecutionTargetField)) return result;
        const target =
          activeRegistry.byToolName.get(input.call.name)?.() ??
          activeRegistry.fallbacks.at(-1)?.();
        return target ? stampToolResultTarget(result, target) : result;
      });
    });
  }
  onScopeDispose(() => {
    registry.refs--;
    if (registry.refs === 0) {
      registry.hookScope?.stop();
      registry.hookScope = undefined;
      registries.delete(toolCall);
    }
  });
  return registry;
}

export function useLocalToolTargetFallback(
  toolCall: ToolCallService,
  resolveTarget: TargetResolver,
): void {
  const registry = useToolTargetRegistry(toolCall);
  registry.fallbacks.push(resolveTarget);
  onScopeDispose(() => {
    const index = registry.fallbacks.lastIndexOf(resolveTarget);
    if (index >= 0) registry.fallbacks.splice(index, 1);
  });
}

export class TargetToolCallService extends ToolCallService {
  constructor(
    parent: ToolCallService,
    registry: ToolTargetRegistry,
    resolveTarget: (toolName: string) => ToolExecutionTarget | undefined,
    prefix?: { readonly name: string; readonly cwd: string },
  ) {
    super();
    const wrapped = new WeakMap<ToolDefinition, ToolDefinition>();
    return new Proxy(parent, {
      get(t, prop, receiver) {
        if (prop === "useTool") {
          return (tool: ToolDefinition) => {
            const registeredName = prefix ? `${prefix.name}__${tool.name}` : tool.name;
            const resolver: TargetResolver = () => resolveTarget(tool.name);
            registry.byToolName.set(registeredName, resolver);
            onScopeDispose(() => {
              if (registry.byToolName.get(registeredName) === resolver) {
                registry.byToolName.delete(registeredName);
              }
            });
            if (!prefix) {
              parent.useTool(tool);
              return;
            }
            const next = Object.assign(Object.create(tool) as ToolDefinition, {
              name: registeredName,
              declaration() {
                const decl = tool.declaration();
                return Object.assign(
                  Object.create(Object.getPrototypeOf(decl)) as ToolDeclaration,
                  decl,
                  {
                    name: registeredName,
                    description: `[Executor: ${prefix.name} (${prefix.cwd})] ${decl.description}`,
                  },
                );
              },
            });
            wrapped.set(tool, next);
            parent.useTool(next);
          };
        }
        if (prop === "getToolSignal") {
          return (tool: ToolDefinition) => parent.getToolSignal(wrapped.get(tool) ?? tool);
        }
        const value = Reflect.get(t, prop, receiver);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });
  }
}
