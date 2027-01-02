---
name: pr-review-checklist
description: Question-driven deep-review checklist for PR Reviewer covering mechanical gates, repo-native specs, root-cause and migration completeness, interface subtraction, decoupling, extensibility, type/reactivity invariants, scale/recovery, AGENTS.md rules, and UI smoke checks.
---

# PR Review Checklist

## Step A — Mechanical Gates

- [ ] Diff-aware `vp fmt --check` and typecheck/lint pass on PR-touched files diffed against `origin/<baseBranch>` (defaulting to `main` when omitted; e.g. `factory/auto-runs` for factory auto-runs). Never escalate pre-existing repo-wide baseline debt.
- [ ] **Hard scope guardrail**: Reject any PR that modifies root config (`vite.config.ts`, `tsconfig.json`, `pnpm-lock.yaml`), unrelated packages, or unrelated test files outside the confirmed bug's scope.
- [ ] **Zero unrelated formatting churn**: Only modified lines/files are formatted; reject PRs that mix 100+ lines of unrelated Prettier reformatting into a small fix.
- [ ] **If `prKind: "standard"`**: relevant package tests and all newly added unit/e2e tests pass, with zero regressions against `tests/passed-baseline.json`.
- [ ] **If `prKind: "failing_bug_repro"`**: diff touches strictly `tests/` (zero edits to `packages/`, `apps/`, or `tests/passed-baseline.json`); zero regressions against `tests/passed-baseline.json`; any passing regression tests added in the PR pass; confirmed `failing_bug` test(s) genuinely fail on `origin/<baseBranch>` with the exact `bug-judge`-confirmed product failure.
- [ ] No failures in PR-touched files or baseline regressions excused as "pre-existing".
- [ ] Zero style or formatting nitpicks in review output.

## Repo-Native Spec Loading

Before and during Step B, load and check the repository's own contracts:

- [ ] Root `AGENTS.md`
- [ ] Modified (and closely related) packages' `README.md`
- [ ] Relevant `.agents/skills/` for touched domains

## Step B — Question-Driven Deep Review

Investigate from each question into the diff and surrounding codebase rather than passively scanning lines. Ground every finding—and any non-trivial N/A judgment—in concrete code facts.

### 1. Root-Cause, Migration Completeness & Anti-Cheat

- [ ] Does this fix the underlying root cause, or paper over symptoms with a band-aid, retry hack, or silent swallow?
- [ ] For `prKind: "standard"` `fix:` PRs with new tests: if you temporarily break/revert the fix in `reviewWorktree`, does the new test genuinely fail? (Always restore a clean worktree afterward.) For `prKind: "failing_bug_repro"` (no source fix): skip break-the-fix and instead verify independent contract basis, standalone isolation, and non-fixture-bug quality.
- [ ] When replacing or refactoring a pattern, are all legacy paths and old call-sites fully migrated and deleted (no half-migrations)?
- [ ] Are any harness or runtime bugs being worked around in LLM prompts instead of fixed in the harness layer?
- [ ] Are any assertions weakened, tests skipped, or production paths bent with test-only compatibility layers?

### 2. Essentiality & Radical Interface Subtraction

- [ ] **Core interface discipline**: Never alter public interfaces of core packages (`agent-loop`, `context-*`, `di`, etc.) without 100% proven necessity; prefer minimal internal fixes.
- [ ] Is every added public interface, method, option, field, or type alias strictly essential—or can the total public API surface be _reduced_ instead?
- [ ] Does the change add redundant overloads, expose internal plumbing, introduce speculative caching, or keep backward-compatibility compromises just to shrink diff size?
- [ ] Are modified packages' `README.md` files in sync (listing only main public interface signatures with brief annotations and no extra prose), with extensible interfaces carrying a top comment and documented extensions?
- [ ] Does the PR description's `ts` `+`/`-` public interface diff accurately match all public signature changes in the code?

### 3. Ownership, Decoupling & DI Scope Alignment

- [ ] Does any service, context, or app shell accumulate foreign responsibilities (god-object creep)?
- [ ] Are orthogonal domains coupling across boundaries (e.g., protocol-agnostic packages coupling to specific protocols, tools, or UI)?
- [ ] Are service instances glued onto data structures or DTOs instead of resolved through DI?
- [ ] Does each service's DI scope and lifecycle (global vs session vs preset) match its true ownership and lifetime, or should responsibilities be split or merged?

### 4. Open-Closed Extensibility vs Hardcoding

- [ ] Did implementing a new feature require editing existing core packages instead of using or adding an extensible variant, hook, or registration slot?
- [ ] Does the change introduce hardcoded unions, enums, regexes, whitelists, `instanceof` special-cases, or magic `order` numbers where composition or extensibility belongs?
- [ ] Are any VS Code-centric concepts leaking into core harness packages outside the VS Code compatibility layer?

### 5. Type Precision, Invariants & Reactivity

- [ ] Are entity or domain IDs typed with `@harness/brand` rather than bare `string`?
- [ ] Are optional `?` fields or defensive `??` fallbacks masking invariants that should be guaranteed?
- [ ] Is reactivity idiomatic (plain getter vs unnecessary `computed`, no pointless `watchEffect`s)?
- [ ] Are public names appropriately scoped (not overly broad/generic), comments minimal and incremental, and all repo source/comments strictly in English?

### 6. Sibling-Site Sweep & Scale/Recovery Invariants

- [ ] Do sibling packages, parallel handlers, or similar call-sites share the same bug, invariant, or pattern that was missed? For single-domain bug-fix PRs, DO NOT block on out-of-scope sibling packages; emit sibling occurrences as non-blocking `follow_up_leads` so `factory-orchestrator` can queue them in future cycles.
- [ ] For state, persistence, or collection changes: does the design hold under unbounded sessions/records (no unbounded eager loads or scans), and does it recover cleanly after power-loss or restart?

### 7. `AGENTS.md` Architecture Rules

- [ ] **DI `constructor` purity**: only declares dependencies, initializes own fields, and registers lifecycle/reactive callbacks; never calls injected services or reads their state.
- [ ] **Initialization**: DI service init lives in `onServiceInit`; `scope.ready()` is awaited before using services.
- [ ] **Cross-service registrations**: hooks, tools, profiles, etc. live in the assembly layer (`useXxx` / `defineSetup`), not in `onServiceInit`.
- [ ] **`use*` contract**: every `use*` function/method is synchronous (never `async`) and called inside an active `EffectScope`.
- [ ] **Persistence contract** (when touching persistence): `SqliteService.write()` fixes content and enqueues synchronously without returning a Promise; synchronous batches commit atomically; runtime uses in-memory state as source of truth.
- [ ] **Package boundaries**: `ui-*` packages contain no backend implementations; `apps/` contains only assembly and app-specific services.

### 8. Conditional UI Smoke Check (`Browser`)

- [ ] Triggered only when the PR touches `ui-*` packages or frontend flows.
- [ ] Rendered flow verified via `Browser` using `Browser.open(url, { mode: "playwright" })` (so background/unattended reviews do not require a connected UI client or hijack the user's in-app browser tabs) with zero console errors and zero failed network requests.
- [ ] Light/dark theme parity holds (no hardcoded colors), icons/layout/alignment are clean, and no redundant UI controls or chrome were introduced.

## Step C — Re-Review Delta Discipline

- [ ] On `round >= 2`: verify each `prevBlockers` item is resolved (or rebutted with falsifiable code evidence) and scan only the new delta for regressions.
- [ ] Reuse the exact `id` if a previous blocker remains unresolved.
- [ ] Confirm `reviewWorktree` is clean before sending the verdict.

## Dynamic Rules

1. Reject legacy/backward-compat or automatic migration code (prohibited by `AGENTS.md`).
2. Reject environment-specific assumptions leaked into shared web/node layers (e.g., allowing `node:` builtins in web-shared validators).
3. Reject conflating in-memory LRU runtime eviction/re-mount with session reload/fork, or gating multi-session views on `activeId === sessionId`.
4. Reject pre-validation state allocation (e.g., allocating map entries before validating IDs) and broad `.catch(() => {})` / `signal.aborted` exception swallowing.
5. Reject weak or heavily mocked tests (`toBeInstanceOf(Error)` alone, or `vi.mock`ing the SUT's own DI/services).
