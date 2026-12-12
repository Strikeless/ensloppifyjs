/**
 * THROWAWAY SPIKE: es-module-shims (shim mode) as the module loader, with ensloppify patching through its `source` hook.
 * Goal: find blockers and implementation details for our own loader ("path B"). Not meant to be merged.
 *
 * All module URLs live under https://e.invalid/ and are served from memory by the source hook (no network).
 */
import { test, assert, beforeAll } from "vitest";
import { SourcePatcher, type SourcePatchImplementation } from "../patcher";
import { SourcePatchScriptData } from "../data";

declare const importShim: any;

const files: Record<string, string> = {};
const served: string[] = [];
const patchImplementations: SourcePatchImplementation[] = [];
let sourcePatcher: SourcePatcher;
let globalsAddedByInit: string[] = [];

/** Patches a module's source with ensloppify, returning the patched source (or the original if nothing matched). */
async function patchSource(url: string, source: string): Promise<string> {
    const scriptData = SourcePatchScriptData.ofModuleSource(source, url);
    for (const patchFunction of await sourcePatcher.getMatchingPatchFunctions(scriptData)) {
        await patchFunction(scriptData, sourcePatcher);
    }
    return scriptData.source;
}

beforeAll(async () => {
    sourcePatcher = new SourcePatcher(patchImplementations);
    const globalsBefore = new Set(Object.getOwnPropertyNames(window));

    (window as any).esmsInitOptions = {
        shimMode: true,
        source: async (url: string, fetchOpts: any, parent: string, defaultSourceHook: any) => {
            if (!url.startsWith("https://e.invalid/")) return defaultSourceHook(url, fetchOpts, parent);
            served.push(url);
            const path = url.replace(/[?#].*$/, "");
            if (!(path in files)) throw new Error(`404 ${url}`);
            if (path.endsWith(".json")) return { url, source: files[path], type: "json" };
            return { url, source: await patchSource(url, files[path]), type: "js" };
        },
    };
    await import("es-module-shims");

    globalsAddedByInit = Object.getOwnPropertyNames(window).filter(name => !globalsBefore.has(name));
});

const U = (path: string) => `https://e.invalid/${path}`;
const load = (path: string) => importShim(U(path));

// ---------------------------------------------------------------------------------------------------------------------

test("1. basic: imported module gets patched, relative imports resolve", async () => {
    files[U("basic/root.js")] = `import { value } from "./lib.js"; export { value };`;
    files[U("basic/lib.js")] = `export const value = "original";`;
    patchImplementations.push([U("basic/lib.js"), (sd) => { sd.source = sd.source.replace(`"original"`, `"patched"`); }]);

    const m = await load("basic/root.js");
    console.log("[1] value:", m.value);
    assert(m.value == "patched");
});

test("2. static cycle, deferred use + live binding reassigned later", async () => {
    files[U("cyc/a.js")] = `
        import { readA } from "./b.js";
        export let counter = 1;
        export function bump() { counter++; }
        export const check = () => readA();
    `;
    files[U("cyc/b.js")] = `
        import { counter } from "./a.js";
        export const readA = () => counter;
    `;
    const a = await load("cyc/a.js");
    const before = a.check();
    a.bump();
    const after = a.check();
    console.log(`[2] deferred read via cycle: ${before}; after bump(): ${after} (native ESM would give 1; 2)`);
});

test("3. static cycle, eager call of hoisted function during evaluation (works in native ESM)", async () => {
    files[U("eager/a.js")] = `import { early } from "./b.js"; export function helper() { return "hoisted ok"; } export const result = early;`;
    files[U("eager/b.js")] = `import { helper } from "./a.js"; export const early = (() => { try { return helper(); } catch (e) { return "THREW " + e; } })();`;
    const a = await load("eager/a.js");
    console.log("[3] eager hoisted call across cycle:", a.result);
});

test("4. dynamic imports: self-import, dynamic cycle, variable specifier", async () => {
    files[U("dyn/a.js")] = `
        export const id = Math.random();
        export const self = () => import("./a.js");
        export const viaB = () => import("./b.js").then(b => b.backToA());
        export const byName = (name) => import("./dyn-" + name + ".js");
    `;
    files[U("dyn/b.js")] = `export const backToA = () => import("./a.js");`;
    files[U("dyn/dyn-x.js")] = `export const x = "variable specifier ok";`;
    patchImplementations.push([U("dyn/dyn-x.js"), (sd) => { sd.source += `\nexport const patched = true;`; }]);

    const a = await load("dyn/a.js");
    const selfSame = (await a.self()).id === a.id;
    const cycleSame = (await a.viaB()).id === a.id;
    const x = await a.byName("x");
    console.log(`[4] self-import same instance: ${selfSame}, dynamic cycle same instance: ${cycleSame}, variable specifier: ${x.x}, patched: ${x.patched}`);
    assert(selfSame && cycleSame && x.patched);
});

test("5. import.meta.url and asset URLs", async () => {
    files[U("meta/m.js")] = `export const url = import.meta.url; export const asset = new URL("./logo.png", import.meta.url).href; export const resolved = import.meta.resolve?.("./other.js");`;
    const m = await load("meta/m.js");
    console.log("[5] import.meta.url:", m.url, "| asset:", m.asset, "| resolve:", m.resolved);
    assert(m.url == U("meta/m.js"));
});

test("6. patch that ADDS an import", async () => {
    files[U("added/root.js")] = `export const before = "x";`;
    files[U("added/extra.js")] = `export const extra = "extra loaded";`;
    patchImplementations.push([U("added/root.js"), (sd) => { sd.source = `export { extra } from "./extra.js";\n` + sd.source; }]);
    const m = await load("added/root.js");
    console.log("[6] patch-added import:", m.extra);
    assert(m.extra == "extra loaded");
});

test("7. export * through a cycle", async () => {
    files[U("star/a.js")] = `export * from "./b.js"; export const fromA = "A";`;
    files[U("star/b.js")] = `import { fromA } from "./a.js"; export const fromB = "B"; export const readA = () => fromA;`;
    const a = await load("star/a.js");
    let readA; try { readA = a.readA(); } catch (e) { readA = "THREW " + e; }
    console.log(`[7] export* through cycle: fromB=${a.fromB}, readA()=${readA}`);
});

test("8. JSON module with import attributes", async () => {
    files[U("json/root.js")] = `import data from "./data.json" with { type: "json" }; export { data };`;
    files[U("json/data.json")] = `{ "answer": 42 }`;
    let r; try { r = (await load("json/root.js")).data.answer; } catch (e) { r = "THREW " + e; }
    console.log("[8] json import:", r);
});

test("9. module-shim script tag inserted into head / body", async () => {
    files[U("tag/head.js")] = `window.__headRan = true;`;
    files[U("tag/body.js")] = `window.__bodyRan = true;`;
    for (const [where, path] of [["head", "tag/head.js"], ["body", "tag/body.js"]] as const) {
        const s = document.createElement("script");
        s.type = "module-shim";
        s.textContent = `import "${U(path)}";`;
        document[where].append(s);
    }
    await new Promise(r => setTimeout(r, 300));
    console.log(`[9] module-shim tag in head ran: ${!!(window as any).__headRan}, in body ran: ${!!(window as any).__bodyRan}`);
});

test("10. page-visible globals", () => {
    console.log(`[10] globals added by init: ${JSON.stringify(globalsAddedByInit)} | importShim keys: ${JSON.stringify(Object.keys(importShim))}`);
});

test("11. failing module load, then retry after it becomes available", async () => {
    files[U("fail/root.js")] = `import "./late.js"; export const ok = true;`;
    let first; try { await load("fail/root.js"); first = "loaded?!"; } catch (e) { first = "rejected: " + String(e).slice(0, 80); }
    files[U("fail/late.js")] = `export {};`;
    let second; try { second = (await load("fail/root.js")).ok ? "loaded" : "?"; } catch (e) { second = "rejected again: " + String(e).slice(0, 80); }
    console.log(`[11] first: ${first} | retry: ${second}`);
});

test("12. concurrent loads of the same graph share instances", async () => {
    files[U("conc/root.js")] = `export const id = Math.random();`;
    const [a, b] = await Promise.all([load("conc/root.js"), load("conc/root.js")]);
    console.log("[12] concurrent same instance:", a === b);
    assert(a === b);
});

test("13. page tampering with importShim after init", async () => {
    files[U("tamper/m.js")] = `export const load = () => import("./other.js"); export const meta = () => import.meta.url;`;
    files[U("tamper/other.js")] = `export const v = "other";`;
    const m = await load("tamper/m.js");
    const d = Object.getOwnPropertyDescriptor(window, "importShim")!;
    console.log(`[13] importShim descriptor: writable=${d.writable} configurable=${d.configurable} enumerable=${d.enumerable}`);
    let redefine; try { Object.defineProperty(window, "importShim", { value: () => Promise.reject(new Error("hostile")) }); redefine = "redefined!"; } catch (e) { redefine = "blocked: " + (e as Error).message.slice(0, 60); }
    console.log("[13] redefine importShim:", redefine);
    // The registry hanging off importShim is a plain mutable object that rewritten modules read at runtime.
    const registryEntries = Object.keys(importShim._r).length;
    const savedRegistry = { ...importShim._r };
    for (const k of Object.keys(importShim._r)) delete importShim._r[k];
    let meta; try { meta = m.meta(); } catch (e) { meta = "FAILED: " + (e as Error).message.slice(0, 80); }
    Object.assign(importShim._r, savedRegistry);
    console.log(`[13] import.meta.url after hostile page cleared importShim._r (${registryEntries} entries):`, meta);
});

test("14. timing: lexer-only vs AST parse per module", async () => {
    // A tree of N modules, each ~25 KB, module i imports 2i+1 and 2i+2.
    const N = 150;
    const body = Array.from({ length: 400 }, (_, i) => `export function f${i}(a, b = ${i}) { const o = { a, b, s: \`\${a}-\${b}\` }; return o.a * b + Math.max(a, ${i}); }`).join("\n");
    const run = async (prefix: string, parseAst: boolean) => {
        for (let i = 0; i < N; i++) {
            const deps = [2 * i + 1, 2 * i + 2].filter(j => j < N).map(j => `import "./m${j}.js";`).join("");
            files[U(`${prefix}/m${i}.js`)] = deps + "\n" + body;
        }
        const impl: SourcePatchImplementation = [
            (sd) => { if (sd.sourceOriginCanonicalUrl.includes(prefix + "/") && parseAst) sd.parseAstIfOutdated(); return false; },
            () => {},
        ];
        patchImplementations.push(impl);
        const t = performance.now();
        await load(`${prefix}/m0.js`);
        const ms = performance.now() - t;
        patchImplementations.splice(patchImplementations.indexOf(impl), 1);
        return ms;
    };
    const lexOnly = await run("perf-lex", false);
    const withAst = await run("perf-ast", true);
    console.log(`[14] ${N} modules x ${(body.length / 1000).toFixed(0)} KB: lexer-only ${lexOnly.toFixed(0)} ms, with acorn per module ${withAst.toFixed(0)} ms`);
});
