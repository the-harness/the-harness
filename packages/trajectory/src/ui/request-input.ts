import type { TrajectoryRequestDetails, TrajectoryToolDefinition } from '../types.ts'

/** Resolve shared prompt/catalog snapshots without expanding every saved request. */
export function trajectoryRequestContext(request: TrajectoryRequestDetails, requests: readonly TrajectoryRequestDetails[]): {
  systemPrompt?: string
  system?: unknown
  rawTools?: unknown
  tools?: readonly TrajectoryToolDefinition[]
} {
  const byId = new Map(requests.map(value => [value.id, value]))
  const seen = new Set<string>()
  let current: TrajectoryRequestDetails | undefined = request
  let systemPrompt: string | undefined
  let system: unknown
  let rawTools: unknown
  let tools: readonly TrajectoryToolDefinition[] | undefined
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    systemPrompt ??= current.systemPrompt
    system ??= current.prompt?.system
    rawTools ??= current.prompt?.tools
    tools ??= current.tools
    current = current.contextRequestId === undefined ? undefined : byId.get(current.contextRequestId)
  }
  return { systemPrompt, system, rawTools, tools }
}

/** Materialize only the selected request's input. Saved deltas stay linear in log size. */
export function trajectoryRequestInput(request: TrajectoryRequestDetails, requests: readonly TrajectoryRequestDetails[]): unknown {
  const byId = new Map(requests.map(value => [value.id, value]))
  const chain: TrajectoryRequestDetails[] = []
  const seen = new Set<string>()
  const warnings: string[] = []
  let current: TrajectoryRequestDetails | undefined = request
  while (current?.prompt) {
    if (seen.has(current.id)) { warnings.push(`Cyclic request input: ${current.id}.`); break }
    seen.add(current.id)
    chain.push(current)
    if (!Number.isSafeInteger(current.prompt.keep ?? 0) || (current.prompt.keep ?? 0) <= 0) break
    const base: string | undefined = current.prompt.baseRequestId
    current = base === undefined ? undefined : byId.get(base)
    if (base !== undefined && current?.prompt === undefined) warnings.push(`Unavailable base request: ${base}.`)
  }
  let messages: unknown[] = []
  for (const entry of chain.reverse()) {
    const prompt = entry.prompt!
    const keep = prompt.keep ?? 0
    if (!Number.isSafeInteger(keep) || keep < 0) {
      warnings.push(`Invalid retained message count in ${entry.id}: ${keep}.`)
      messages = [...prompt.messages]
      continue
    }
    if (keep > messages.length) warnings.push(`Request ${entry.id} retains ${keep} messages; only ${messages.length} are available.`)
    messages = [...messages.slice(0, keep), ...prompt.messages]
  }
  warnings.push(...(request.prompt?.warnings ?? []).filter(warning => !warning.startsWith('Unavailable request message:')))
  for (const message of messages) {
    if (message && typeof message === 'object' && 'unavailableMessageHash' in message) warnings.push(`Unavailable request message: ${String(message.unavailableMessageHash)}.`)
  }
  const context = trajectoryRequestContext(request, requests)
  // Cache annotations are per request. Copy only the paths being annotated.
  let input: unknown = { system: context.system ?? context.systemPrompt, tools: context.rawTools ?? context.tools, messages }
  for (const control of request.prompt?.cacheControl ?? []) input = annotate(input, control.path, control.value)
  return { ...(input as object), ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}) }
}

function annotate(value: unknown, path: readonly (string | number)[], annotation: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (path.length === 0) return Array.isArray(value) ? value : { ...value, cache_control: annotation }
  const [key, ...rest] = path
  if (key === undefined || ['__proto__', 'constructor', 'prototype'].includes(String(key)) || !Object.hasOwn(value, key)) return value
  if (Array.isArray(value)) {
    if (typeof key !== 'number') return value
    const copy = [...value]
    copy[key] = annotate(copy[key], rest, annotation)
    return copy
  }
  const object = value as Record<string, unknown>
  return { ...object, [key]: annotate(object[key], rest, annotation) }
}
