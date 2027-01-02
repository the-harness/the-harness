---
name: dogfooding
description: "Live dogfooding workflow for running the root dev server and triaging reported bugs into direct HMR fixes, worktree PRs, or restart-after-diagnosis. Do not use this skill unless explicitly instructed by the user."
---

# Dogfooding

## Preview Server

- Start `pnpm start` from the root repository (`main`) on the standard port (`2233`).

## Bug Triage

1. **Clear trivial fixes**: Edit directly in root `main` so HMR takes effect immediately, then commit, push to `main`, and open the commit diff in the user's default browser (e.g. `open <commit-url>` on macOS).
2. **Non-trivial bugs / refactors**: Delegate to a subagent in an isolated worktree following the `AGENTS.md` PR workflow (use a higher-reasoning model such as `Gemini Helium (High)` for complex issues). When the user gives feedback and the direction is clear, proactively instruct the subagent to update the PR without waiting for confirmation.
3. **HMR bugs / runtime instability (recoverable by restart)**: Diagnose the root cause as thoroughly as possible before restarting the server, then route the diagnosed issue to step 1 or 2.

## Verification & Priority

- Always prioritize replying to the user first; run `browser` verification asynchronously afterward so it never blocks responses.
- After starting/restarting the server or applying fixes, verify basic usability in `browser` (page renders cleanly with no console or network errors).
