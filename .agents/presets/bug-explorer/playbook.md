---
name: bug-discovery-playbook
description: Operational playbook for Bug Explorer covering the 7 discovery probes (diff/ref, sibling sweep, browser UI invariants, trajectory friction, DI/HMR lifecycle, stateful/recovery, and build/protocol boundaries), batch sizing, fixture/DI hygiene, and structured PoV handoff to bug-judge.
---

# Bug Discovery Playbook

## Scope & Batch Sizing

- Work inside a dedicated git worktree under `temp/worktrees/` branched off `origin/<baseBranch>` (using the handoff's `baseBranch` / `targetBranch`, defaulting to `main` when omitted; e.g. `factory/auto-runs` for factory auto-runs).
- Keep every batch scoped to **one package or one cohesive feature domain** (typically 1–4 related test files).
- **Scope & convergence cap**: Stay strictly within the assigned package/domain scope, test at most **3–4 concrete hypotheses**, stop exploring as soon as one deterministic, deduplicated, contract-grounded failure is verified, and otherwise stop cleanly and report `no_bug` with a brief summary of leads checked.
- Split unrelated domains into separate candidates/PRs; do not accumulate multi-domain monoliths or spam single-assertion PRs.

## The 7 Discovery Probes

### Probe 1 — Incremental `main` Diff + `references/*` Comparison

1. Determine the exploration window: prefer any caller-supplied `sinceSha` / `targetDomain` / PR range; otherwise inspect `origin/<baseBranch>` (defaulting to `main` when omitted) since the latest merged `bug-explorer` PR (or the most recent ~20 commits if none) to list newly added or modified user-observable behaviors without re-scanning old history.
2. Cross-check corresponding implementations and tests in `references/{deepseek-harness,kimi-code,codex,pi,opencode,zcode}` for edge cases, error recovery, cancellation, and protocol boundaries.
3. Write integration or e2e tests exercising **real collaborating modules and entrypoints**:
   - Mirror real DI/scope assembly (`apps/web/src/server/scope.ts`, `TheAgentPreset`, `defineSetup`) instead of hand-rolled partial mocks.
   - Always `await scope.ready()` after creating a `Scope`.
   - Ensure standalone execution, isolated resources (temp dirs, ephemeral ports), and deterministic teardown.

### Probe 2 — Sibling-Package Horizontal Parity (Generalize Across Siblings)

1. Start from a recently fixed bug, PR, or newly discovered edge case in one package/preset/component.
2. Locate sibling packages, parallel RPC/state-sync handlers, or similar presets/UI components.
3. Verify whether the same failure mode exists in siblings and add targeted tests for any uncovered gaps.

### Probe 3 — Live `:2233` Browser UI Dogfooding & Deterministic UI Invariants

1. Use the `Browser` PTC namespace against the running local app (`http://localhost:2233`, including token when required), always opening tabs with `Browser.open(url, { mode: "playwright" })` so unattended/background runs work without a connected UI client and never hijack the user's in-app browser tabs.
2. Run complete end-to-end user journeys (cold boot clearing `Loading Harness…`, `?mode=browser` isolation, draft → undraft message echo in DOM, streaming, tool output, reload recovery, HMR edits, workspace/preset switching, error states, and **multi-client** `Browser.open` tab routing with two clients viewing different chats).
3. Assert deterministic DOM/style/event invariants whenever applicable so UI bugs become Playwright `failing_bug` tests instead of visual-only reports:
   - **Geometry, clipping & popovers**: hover/action buttons not clipped by ancestor `overflow: hidden` / `contain: paint`; hidden Splitview sashes and QuickPick `.separator` rows non-interactive (`pointer-events: none`); status-bar tooltips/popovers stay within viewport bounds; layout resizes cleanly with viewport.
   - **CSS layers, contrast & theme**: `@layer` order in `document.styleSheets`; light/dark `theme-color` and boot-shell parity across reload without flash; interactive buttons maintain readable fg/bg contrast in both light and dark themes; menu/action adapters preserve defined icons.
   - **Focus, IME & selection**: tab switch focuses composer; IME `compositionstart..compositionend` suppresses premature search/submit; keyboard tree focus visible; detail/bubble text selectable (`user-select: text`).
   - **Error surface**: zero raw `ZodError` / JSON schema dumps leaked into visible UI text.
4. Record concrete evidence using real `Browser` PTC observables:
   - Target `url` and deterministic reproduction `steps`.
   - `Browser.readConsole(tabId, { level: "errors" })` and `{ level: "network" }` entries (`consoleErrors`).
   - Relevant `Browser.inspectAx(tabId, ...)` excerpt (`axSnapshot`) and clear `observedVsExpected` description.
   - Use `Browser.inspectScreenshot(tabId)` for your own in-context visual verification (it returns `Promise<void>` and injects the image into the current session context—it does **not** write to disk or return a file path).
5. Prefer converting confirmed UI bugs into a minimal Playwright e2e test under `tests/`. Only keep `reproCommand: null` for purely visual defects that cannot be expressed as a test.

### Probe 4 — Trajectory / Thinking Friction Mining _(Optional)_

1. When given session trajectories (e.g. from dogfooding or evals), scan for low-false-positive friction signals:
   - `run_code` calls with `timeout >= 180000` or multiple `AgentTeam.wait` calls packed into one script (signals PTC wall-timer/state friction).
   - Mutual-idle stalls (coordinator + all spawned workers idle/errored >60s with no terminal summary).
   - Repeated identical tool/RPC retries (≥3 failed calls to the same tool+target within 5 turns).
   - Error outputs or assistant thinking matching high-signal fingerprints: `route retired`, `already has a child`, `SETUP_NOT_READY`, `EADDRINUSE`, `silently dropped`, `ZodError`, `Cannot read properties of undefined`.
2. Distill repeatable product defects or missing capabilities into minimal standalone repro tests under `tests/`.

### Probe 5 — DI / Scope Lifecycle, Disposal & Live-HMR Chaos

Target newly touched DI services, setups, and presets against real assembly (`apps/web/src/server/scope.ts`, `apps/acp/src/scope.ts`, `tests/di/vite-hmr.test.ts` driver):

1. **Mid-flight dispose**: dispose a scope during `onServiceInit`, async setup, or active streaming—assert zero `unhandledRejection` and zero leaked child scopes/timers.
2. **N-generation replace & GC**: replace a service/variant across generations and verify prior instances are collectable (`WeakRef` / no retention via error stacks or listeners).
3. **Throwing-dependency rollback & recovery**: fail an upstream service init and confirm clean rollback and subsequent recovery.
4. **Live double-HMR liveness**: trigger consecutive SSR/DI module reloads while a client is connected; assert zero duplicate child scope IDs (`already has a child`), zero `SETUP_NOT_READY` escapes, and desired-state reconciliation holds (e.g. extension host / active routes recover instead of freezing permanently).
5. **Deferred/missing preset gating**: boot sessions whose preset is async-loaded or temporarily unavailable.

### Probe 6 — Stateful Transition Matrix, Crash-Recovery & Process Teardown

1. **Adversarial state-machine sequences** (real server scope + `StateSync`/RPC/UI client): `cold boot → draft → send message (undraft DOM echo) → preset/ACP switch → model/effort change → start run → mid-run model/preset switch → steer/queue → abort → rewind → fork → restart server → reload`.
   - Assert stepwise invariants: pending inputs never leak into committed transcript; forked child inherits no `inFlight` run; mid-run model edits defer cleanly; config streams (incl. cross-client push) and secrets/auth survive server restart identically.
2. **Transport fault & recovery**: blackhole/drop WS frames across heartbeat intervals or retire server routes mid-stream—verify recoverable disconnect handling (no false fatal banner) and automatic post-reconnect reconciliation.
3. **Persistence atomicity & process hygiene**: send `SIGTERM`/`SIGKILL` after session/fork/fs writes and verify SQLite prefix-equivalence recovery on reopen (`AGENTS.md` Backend Persistence contract); after aborting bash/ext-host/test servers, assert zero surviving child PIDs or leaked listening ports (`EADDRINUSE`).

### Probe 7 — Build/Runtime Boundaries & Adversarial Proxy/Protocol Matrix

1. **Browser/Node & package boundaries**: verify `*/ui` and web-client entries pull zero Node-only modules (e.g. `@harness/config` server paths), imports match declared `package.json` workspace deps, and packaged/prod entrypoints (`apps/web` `prod.ts`, `apps/acp` CLI) boot, flush a write, and exit cleanly.
2. **In-app browser proxy & CSP matrix**: local mock HTTP server exercising strict nonce-CSP, `unsafe-inline`, import maps, cross-site cookie isolation, popup storms, and frame unload during top-level navigation.
3. **LLM / MCP / PTC wire-edge matrix**: mock SSE/MCP/PTC inputs covering empty thinking-block replay, non-Claude Anthropic params, `max_tokens`-truncated tool calls, unterminated SSE frames, paginated MCP `tools/list`, immediate abort, and PTC AST edge syntax.

## Pre-Handoff Self-Check

Before sending any candidate to `bug-judge`, verify:

- [ ] **Early deduplication passed** (checked `gh pr list --state open --search "<package or symbol>" --limit 20` and `gh issue list --state open --search "<package or symbol>" --limit 20`, plus recently merged/closed PRs if relevant, **before** writing the repro test; recorded query and result in `dedupCheck`).
- [ ] All edits are strictly under `tests/` (zero source changes, zero edits to `tests/passed-baseline.json`).
- [ ] `vp check` passes in your worktree so type/lint/formatting issues are not passed downstream.
- [ ] Test names and parameter names are **stable and unique** (per `AGENTS.md` baseline rules—no dynamic timestamps, random suffixes, or duplicate titles).
- [ ] Each test runs and produces the expected outcome standalone (no reliance on test execution order).
- [ ] Every failing test has a genuine **independent contract basis** (`AGENTS.md`, package `README.md`, `references/*`, or wire protocol), and no earlier setup/DI error is masking the assertion.
- [ ] Candidate `tests/` files are saved on disk inside `worktree` (uncommitted edits are fine; `bug-judge` copies `files` directly from `worktree` into its clean detached worktree).

## Candidate Handoff Payload (to `bug-judge`)

Deliver via cross-session `Sessions.sendMessage(judgeSessionId, JSON.stringify(payload, null, 2))` (discovering `judgeSessionId` via `Sessions.list()`) or via intra-team `judge.send(payload)` when spawned with `AgentTeam.spawn`:

```json
{
  "slug": "<short-domain-slug>",
  "domain": "<package-or-feature-domain>",
  "probe": "diff-ref | sibling-sweep | browser-ui | trajectory | lifecycle-hmr | stateful-recovery | boundary-protocol",
  "fromSessionId": "<Sessions.selfId>",
  "baseBranch": "<baseBranch or main>",
  "worktree": "temp/worktrees/<explorer-worktree>",
  "branch": "<explorer-branch>",
  "files": ["tests/<domain>/<file>.test.ts"],
  "candidates": [
    {
      "id": "<stable-slug>",
      "kind": "failing_bug | regression_test | ui_bug",
      "claim": "<concise description of the bug or protected invariant>",
      "contractBasis": "<exact AGENTS.md rule, package README.md signature, reference path, or protocol spec>",
      "dedupCheck": "<gh pr/issue search query run before writing the repro test and summary of result>",
      "reproCommand": "<exact standalone command, or null for purely visual UI bug>",
      "uiEvidence": {
        "url": "http://localhost:2233/...",
        "steps": ["..."],
        "consoleErrors": ["..."],
        "axSnapshot": "<relevant AX excerpt from Browser.inspectAx>",
        "observedVsExpected": "<observed defect vs expected UI behavior>"
      }
    }
  ]
}
```

## Confirmed PR Handoff Payload (to `review-orchestrator`)

For confirmed candidates with test files under `tests/`, open a single-domain PR and send this exact `pr_ready` payload via `Sessions.list()` + `Sessions.sendMessage(orchestratorId, JSON.stringify(payload, null, 2))`:

```json
{
  "type": "pr_ready",
  "pr": 123,
  "branch": "<explorer-branch>",
  "headSha": "<commit-sha>",
  "worktree": "temp/worktrees/<explorer-worktree>",
  "prKind": "standard | failing_bug_repro",
  "summary": "Short description of the test/repro batch",
  "fromSessionId": "<Sessions.selfId>",
  "judgeVerdict": "<bug-judge verdict object when prKind is failing_bug_repro>"
}
```

For a confirmed `kind: "ui_bug"` with `reproCommand: null` (purely visual / no test file), do **not** open an empty PR—file a structured GitHub Issue (`gh issue create`) with the verified `url`, `steps`, `consoleErrors`, `axSnapshot`, and `observedVsExpected`.
