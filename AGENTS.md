# Project Conventions

## Project Goal

This project aims to rewrite a Harness (i.e., an Agent) from scratch.

Core design principle: every design adopts the best available approach.

## Technology Choices

- Core principles: DI, PTC-native, extensible, HMR.
- Core stack: TypeScript, VitePlus, Vite, Vue, Vitest.
- `reactivity` corresponds to `@reactive-vscode/reactivity` (providing `ref`, `reactive`, `shallowReactive`, `computed`, `watch`, `watchEffect`, `effectScope`, etc.).
- Tools with LTS releases (such as Node.js) use a recent LTS major version; non-LTS configs (such as compile targets) use a recent stable version.

Do not introduce complex logic without explicit human confirmation.

## Repository Structure

- Each DI service is an independent package with its own directory.
- If a UI service is subordinate to a backend service, it belongs in the backend service's package (`.` exports the backend core, `./ui` exports the subordinate UI, `./workbench` exports workbench integration); the reverse does not hold (`ui-*` packages must not contain backend implementations).
- `packages/`: pure TypeScript source libraries, with no build step and no `dist`.
- `apps/`: each package has a build step and produces a final application. `apps/` may only contain the service assembly layer and app-specific services; general logic such as core UI logic belongs in appropriate or new packages under `packages/`.
- `temp/worktrees/`: place all temporary Git worktrees here, using descriptive subdirectory names.
- `temp/artifacts/`: place all temporary artifacts (logs, screenshots, test reports, debug outputs) here.
- VS Code integration is incidental; the core is the Harness system itself, and designs must not be VS Code-centric.
- VS Code compatibility layer APIs only serve compatibility needs and follow VS Code API style; all other modules must maintain this project's own design style and remain unaffected.

## Development Workflow

- Include the token when opening a preview server.
- Do not run check scripts such as fmt, lint, or test unless explicitly requested by the user; however, any e2e tests added during work must pass before submitting a PR.
- Do not automatically add tests when developing features.
- There is no test coverage requirement.
- When encountering a bug, add a corresponding e2e test.
- Background development agents may proactively look for potential issues, report them, and add tests.
- Write minimal comments in code; each comment must provide incremental information that cannot be inferred from the codebase.
- Extensible interfaces must have a comment at the top of the interface and be noted in `README.md`; otherwise, an interface is non-extensible.
- Any extension of an interface must be documented in `README.md`.
- Do not write Markdown documentation unless explicitly requested.
- Every package must have a `README.md` containing only the signatures of its main public interfaces (not all exports) and brief annotations for their methods or fields, with no other content, keeping it concise. This rule takes precedence over the Markdown restriction above.
- If a persistence schema changes, migrate local data manually; do not add compatibility or automatic migration logic to the codebase.
- Inside a DI service's `constructor`, only declare dependencies, initialize own fields, and register lifecycle/reactive callbacks; do not call injected services or read their state. Place DI service initialization logic in `onServiceInit`, and await `scope.ready()` after creating a `Scope` before using its services.
- Cross-service registrations (such as hooks, tools, profiles, etc.) must not be placed in `onServiceInit`; they must be placed in the assembly layer (`useXxx` / `defineSetup`).
- All functions or methods starting with `use*` must be called synchronously within an active `EffectScope` (such as another `use*`, `defineSetup`, `useSetup`, `scope.setup` / `scope.run`, or Vue `setup()`), and must not be `async` themselves.

## Test Organization

- App-internal tests are placed alongside the app under `apps/` and must all pass.
- All other tests are placed under `/tests` at the repository root, organized by scenario and scope.
- `tests/passed-baseline.json` records cumulatively passing tests. Ordinary failures in root tests do not block CI, while failing, skipped, or missing tests from the baseline count as regressions.
- CI appends newly passing tests to the baseline on both the main branch and PRs without automatically deleting old entries; test names and parameter names must be stable and unique.

## Commits & PR Conventions

Commit frequently. When the user decides to move on to the next task, if the previous step's changes are complete, commit automatically; otherwise, do not commit yet.

- All changes (even temporary ones) must be made in a new worktree under `temp/worktrees/`, not in the root repository.
- If an open PR already exists, prefer updating the current PR; if code was changed without a PR, proactively open one (generally not as a draft).
- PR titles must follow Conventional Commits.
- Merging a PR requires explicit user instruction.
- PRs must be merged via squash merge.
- Merging a PR does not require waiting for CI to finish or verifying tests.
- After merging a PR, update the root repository to the latest `main` branch.
- PR descriptions must clearly list public interface signature changes, with no long prose. When interfaces change, use `ts` code blocks, prefix added/removed lines with `+` / `-`, and include unchanged methods as well.

## Technical Discussion & Decisions

Make good use of GitHub Issues. Every undecided technical issue must have a GitHub issue created for discussion. When necessary, link relevant issues in code comments.

When discussing technical decisions, it is recommended to use subagents to explore designs in `references/{kimi-code,deepseek-harness,codex,pi,opencode,zcode}` in parallel before deciding.

## Backend Persistence

- Business state is persisted centrally by a core service, using SQLite by default and other media only when necessary. All media follow the same contract: state after power-loss recovery must be equivalent to executing some prefix of writes in global acceptance order.
- Business writes must fix their content and enqueue synchronously before returning. `SqliteService.write()` must not return a Promise; normal return only means accepted. While the process runs and storage is healthy, accepted writes must eventually be flushed to disk.
- Writes within a single continuous synchronous execution must take effect atomically as a batch. If any write in the batch fails to enqueue or commit, even if the caller catches the exception, the entire batch must leave no persistent effect, and subsequent batches must not overtake it. Writes across `await` boundaries may commit in separate batches.
- Runtime uses in-memory business state as the source of truth; ordinary persistence reads are not guaranteed to reflect just-written data. Except for one-time loads such as session recovery, read from disk only when necessary, and the caller is responsible for ensuring the read version meets its requirements.
