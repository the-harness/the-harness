---
name: harness-source
description: Use when inspecting Harness's own source code, package interfaces, DI services, setups, or how the current app is wired. Guides read-only lookup through the HarnessSource virtual filesystem (`packages/` and `app/`).
---

# Harness Source

`HarnessSource` is a **read-only** virtual filesystem exposing Harness's own source code:

- `packages/` — all Harness library packages
- `app/` — the currently running Harness application (when launched from an `apps/*` entrypoint)

`HarnessSource` is separate from the user's working directory (`Local` / `cwd`). Never infer `cwd` from `HarnessSource`, and never attempt to write to or derive host paths from it.

## Lookup Workflow

1. **Discover packages or app layout**
   - `await HarnessSource.ls(".")` → `["packages/", "app/"]`
   - `await HarnessSource.ls("packages")` → list all package directories
   - `await HarnessSource.ls("app")` → list the running app's files

2. **Start with `README.md` for public interfaces**
   - Every package maintains a concise `README.md` with its main public interface signatures and annotations:
     ```ts
     await HarnessSource.inspectFile("packages/<pkg>/README.md")
     ```
   - Check `packages/<pkg>/package.json` for subpath exports (`"."`, `"./setups"`, `"./types"`, `"./ptc"`, etc.).

3. **Search and read implementation**
   - Always pass `"packages"` (or `"packages/<pkg>"`) or `"app"` as `path` to `glob` and `grep` (root `"."` is virtual and does not support `glob`/`grep`):
     ```ts
     await HarnessSource.glob("**/*.ts", { path: "packages/<pkg>" })
     await HarnessSource.grep("defineSetup", { path: "packages/<pkg>" })
     await HarnessSource.grep("TheAgentPreset", { path: "app" })
     ```
   - Read source files in bounded slices:
     ```ts
     await HarnessSource.inspectFile("packages/<pkg>/src/index.ts", { offset: 1, limit: 150 })
     ```
