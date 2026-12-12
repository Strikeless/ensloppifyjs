# Spike: es-module-shims as the module loader (throwaway, path A)

Setup: es-module-shims 2.8.4 in shim mode, with ensloppify's `SourcePatcher` run inside its `source` hook.
Modules are served from memory under `https://e.invalid/`. Run in Chromium and Firefox via vitest browser mode:
`npx vitest run --silent=false --reporter=verbose src/spike/`

## Results (same in both browsers unless noted)

| # | Case | Result |
|---|------|--------|
| 1 | Imported module patched, relative imports | ✅ |
| 2 | Static cycle: deferred read, then the `let` is reassigned | ⚠️ read works, but the update is **not live** (`1; 1`; native ESM gives `1; 2`) |
| 3 | Static cycle: other module calls a hoisted function during evaluation | ❌ `helper is not a function` (works in native ESM) |
| 4 | Dynamic self-import, dynamic cycle, `import("./dyn-" + name + ".js")` | ✅ single instances; variable specifier loaded and patched |
| 5 | `import.meta.url`, `new URL("./x", import.meta.url)`, `import.meta.resolve` | ✅ original URLs |
| 6 | Patch that **adds** an import | ✅ (imports are lexed after the source hook) |
| 7 | `export *` through a cycle | ✅ |
| 8 | JSON module (`with { type: "json" }`) | ✅ (the source hook has to return `type: "json"`) |
| 9 | `<script type="module-shim">` added to `head` / `body` | ✅ head, ❌ body (only `head` is observed) |
| 10 | Page-visible globals | `esmsInitOptions`, `importShim` (keys: `source, defer, resolve, getImportMap, addImportMap, version, _r, _s, _i`) |
| 11 | A failed load, then a retry once the module exists | ❌ the failure is cached; the retry gets the same error |
| 12 | Concurrent loads of the same graph | ✅ same instance |
| 13 | Page tampering | `importShim` is non-writable and non-configurable ✅, but clearing the mutable `importShim._r` breaks `import.meta.url` in loaded modules ❌; `_s` exposes all sources |
| 14 | 150 modules × 43 KB (6.4 MB) | lexer only: **184 ms** (Chromium) / **286 ms** (Firefox); Acorn per module: **870 ms** / **1547 ms** |

## Implications for our own loader (path B)

- **The pipeline order is confirmed:** fetch → patch (source hook) → lex the *patched* source → load dependencies → link → blob. Patch-added imports and variable `import()` come for free.
- **Core API:** we had to call `getMatchingPatchFunctions` and apply the patches by hand, because `getPatchedSource` is private. The core should expose "patch this source", and creating blobs should move out of the core.
- **Parsing:** lex every module, and run Acorn only when a condition or patch asks for the AST. Acorn on every module costs about 5× the whole load. Cheap condition helpers (URL, plain substring on the source) would help users stay fast.
- **Cycles:**
  - (2) Could be fixed: have the shell hand over the real module's *namespace object*, which is live, and rewrite the cyclic importer's references to `ns.x`. That needs scope analysis, but only for modules inside a cycle.
  - (3) Can't be fixed with blobs short of merging the cycle into a single module (bundler-style). Document it as a limitation, warn, and maybe add merging later.
- **Failures:** don't cache failed loads (same as our earlier `patchDataToBlobUrl` fix).
- **Interception:** we need our own script interception (body included, plus parser-inserted and classic scripts). es-module-shims covers neither body-appended scripts nor classic scripts' `import()`.
- **Resilience:** no globals. Rewritten modules should import a runtime *module* whose state stays private in its closure. Its blob URL can leak through stack traces, but importing it only yields its exports, which can be frozen.
- **Non-JS modules:** pass them through by type (from the content type or import attributes), and never patch them as JS.
