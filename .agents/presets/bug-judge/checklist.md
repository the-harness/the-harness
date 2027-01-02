---
name: bug-judge-checklist
description: Anti-noise verification checklist for Bug Judge covering fixture/DI assembly audit, independent contract basis, test isolation, clean main repro, reachability, and deduplication.
---

# Bug Judge Checklist

## 4 Anti-Noise Kill Switches

### 1. Fixture & DI Assembly Audit

- [ ] Compare the test's DI `Scope` / service wiring against real production assembly (`apps/web/src/server/scope.ts`, `TheAgentPreset`, `BaseAgentPreset`, and relevant `use*` setups).
- [ ] Reject if the failure is caused by missing DI registrations, missing `await scope.ready()`, invalid/outdated protocol parameters, or uninitialized mocks.
- [ ] Reject if an earlier setup/runtime error masks the claimed assertion (verify the actual failing stack trace matches the claimed bug).

### 2. Independent Contract Basis

- [ ] Confirm the expected behavior is grounded in an independent source (`AGENTS.md`, package `README.md`, `references/*`, or real wire protocol).
- [ ] Reject tests that merely enshrine buggy current behavior as expected.
- [ ] Reject claims that contradict `AGENTS.md` (e.g., requesting unrequested compatibility layers, automatic persistence migration, or VS Code-centric designs) or package `README.md` public contracts.

### 3. Isolation & Real Assertion

- [ ] Run the test standalone (`pnpm vitest run <file>` or Playwright single-file run) in the clean detached worktree (`temp/worktrees/judge-bug-<slug>`, populated strictly by copying `payload.files` under `tests/` from `payload.worktree`).
- [ ] Reject tests that depend on shared sockets/ports/files/global singletons or execution order with other tests.
- [ ] Confirm assertions are concrete and directly verify the claimed defect (reject tautological, overly broad `toThrow()`, or empty assertions), and that test names / parameter names are stable and unique.

### 4. Clean `<baseBranch>` Repro, Real Reachability & Dedup

- [ ] Confirm the PoV reproduces cleanly on `origin/<baseBranch>` (defaulting to `main` when omitted; e.g. `factory/auto-runs` for factory auto-runs) in `temp/worktrees/judge-bug-<slug>` (exact command + exit code recorded).
- [ ] For UI/UX bugs: independently reproduce via `Browser` PTC using `Browser.open(url, { mode: "playwright" })` (avoiding "no UI client connected" failures and never hijacking the user's in-app browser tabs), and verify `url`, `steps`, `consoleErrors` (`Browser.readConsole`), `axSnapshot` (`Browser.inspectAx`), `observedVsExpected`, and in-context visual check via `Browser.inspectScreenshot(tabId)` (note: `inspectScreenshot` returns `Promise<void>` for in-context inspection only, not a file path).
- [ ] Confirm the failure state is reachable through real public APIs or user flows (reject impossible fabricated internal states).
- [ ] Search open GitHub Issues and PRs (`gh issue list --state open`, `gh pr list --state open`) and reject duplicates with `duplicateOf`.

## Verdict Gating

- **`reject_test`**: Triggered by any failed kill switch above (fixture bug, bad contract basis, flaky/non-isolated test, unreachable state, or duplicate). Return concrete `blockers` to `bug-explorer` (cross-session via `Sessions.sendMessage(fromSessionId, ...)` or intra-team via `AgentTeam.send`).
- **`needs_human`**: Repro is genuine and isolated, but the right product/design behavior is undecided or ambiguous. Flag `needs-decision` without bouncing.
- **`confirm`**: All 4 kill switches pass; candidate is either:
  - A verified failing product-bug test or high-value passing regression test under `tests/` ready for a module-scoped PR handed off to `review-orchestrator` via `Sessions.list()` + `Sessions.sendMessage` (`pr_ready` with `prKind: "failing_bug_repro"` or `"standard"`), or
  - A verified purely visual `ui_bug` (`reproCommand: null`, no test file) that should be filed as a structured GitHub Issue (never an empty PR).
- [ ] Detached worktree `temp/worktrees/judge-bug-<slug>` has been removed cleanly.

## Dynamic Rules

1. Reject legacy/backward-compat or automatic migration code (prohibited by `AGENTS.md`).
2. Reject environment-specific assumptions leaked into shared web/node layers (e.g., allowing `node:` builtins in web-shared validators).
3. Reject conflating in-memory LRU runtime eviction/re-mount with session reload/fork, or gating multi-session views on `activeId === sessionId`.
4. Reject pre-validation state allocation (e.g., allocating map entries before validating IDs) and broad `.catch(() => {})` / `signal.aborted` exception swallowing.
5. Reject weak or heavily mocked tests (`toBeInstanceOf(Error)` alone, or `vi.mock`ing the SUT's own DI/services).
