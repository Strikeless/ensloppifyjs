import { test, assert } from "vitest";
import { patchImportedModulesRecursively } from "./patch_imported_modules";
import { SourcePatchScriptData } from "../data";
import { SourcePatcher, SourcePatchImplementation } from "../patcher";

test(
    "matchingImportedScriptsGetPatched",
    async () => {
        let barPatcherRan = false;
        const dummyImportedSourceDownloadCallback = (url: string) => `/* ${url} */`;
        const patchers: SourcePatchImplementation[] = [
            patchImportedModulesRecursively(dummyImportedSourceDownloadCallback),
            [
                "https://example.com/bar",
                (..._patchFunctionArgs) => { barPatcherRan = true; },
            ]
        ];

        const scriptData = SourcePatchScriptData.ofModuleSource(
            `import { foo } from "./bar";`,
            "https://example.com/",
        )

        const sourcePatcher = new SourcePatcher(patchers);
        await sourcePatcher.patchDataToBlobUrl(scriptData);

        assert(barPatcherRan, "Patcher for imported module didn't run");
    }
);

test(
    "reExportedModulesGetPatched",
    async () => {
        let barPatcherRan = false;
        const dummyImportedSourceDownloadCallback = (url: string) => `/* ${url} */`;
        const patchers: SourcePatchImplementation[] = [
            patchImportedModulesRecursively(dummyImportedSourceDownloadCallback),
            [
                "https://example.com/bar",
                (..._patchFunctionArgs) => { barPatcherRan = true; },
            ]
        ];

        const scriptData = SourcePatchScriptData.ofModuleSource(
            `export * from "./bar";`,
            "https://example.com/",
        );

        const sourcePatcher = new SourcePatcher(patchers);
        const patchedBlobUrl = await sourcePatcher.patchDataToBlobUrl(scriptData);

        assert(barPatcherRan, "Patcher for re-exported module didn't run");
        assert(patchedBlobUrl != null, "Re-exporting module wasn't patched to point to the patched module");
        assert(scriptData.source.startsWith(`export * from "blob:`), `Re-export wasn't redirected: ${scriptData.source}`);
    }
);

test(
    "reExportsWorkEndToEnd",
    async () => {
        // Actually import the patched modules, to verify that every re-export form keeps working once redirected to blob URLs,
        // and that a module re-exported in several ways is still only instantiated once.
        const files: Record<string, string> = {
            "https://example.com/lib.js": `
                export const a = "original";
                export const b = "b";
                const s = "s";
                export { s as "string name" };
                export default "default";
            `,
            "https://example.com/mid.js": `
                export * from "./lib.js";
                export * as ns from "./lib.js";
                export { a as renamedA } from "./lib.js";
                export { default, "string name" as str } from "./lib.js";
                export const local = "local";
            `,
        };
        const patchers: SourcePatchImplementation[] = [
            patchImportedModulesRecursively((url: string) => files[url]),
            ["https://example.com/lib.js", (scriptData) => { scriptData.source = scriptData.source.replace(`"original"`, `"patched"`); }],
        ];

        const rootScriptData = SourcePatchScriptData.ofModuleSource(
            `export * from "./mid.js"; export { default } from "./mid.js";`,
            "https://example.com/root.js",
        );
        const sourcePatcher = new SourcePatcher(patchers);
        const rootBlobUrl = await sourcePatcher.patchDataToBlobUrl(rootScriptData);
        assert(rootBlobUrl != null, "Root wasn't patched");

        const root = await import(/* @vite-ignore */ rootBlobUrl.href);
        const actualExports = {
            a: root.a, b: root.b, renamedA: root.renamedA, nsA: root.ns.a,
            default: root.default, str: root.str, local: root.local,
            sameInstance: root.ns.a === root.a,
        };
        const expectedExports = {
            a: "patched", b: "b", renamedA: "patched", nsA: "patched",
            default: "default", str: "s", local: "local",
            sameInstance: true,
        };
        assert(
            JSON.stringify(actualExports) == JSON.stringify(expectedExports),
            `Expected ${JSON.stringify(expectedExports)}, got ${JSON.stringify(actualExports)}`,
        );
    }
);

/**
 * Creates a download callback serving the given in-memory files, which throws if called an unreasonable number of times.
 * The limit guards against runaway recursion, which would otherwise starve the event loop and hang the test runner.
 */
function inMemoryDownloadCallback(files: Record<string, string>, maxDownloads: number = 200) {
    let downloadCount = 0;
    return (url: string) => {
        if (++downloadCount > maxDownloads) throw new Error(`Exceeded ${maxDownloads} downloads, runaway recursion?`);
        const source = files[url];
        if (typeof source == "undefined") throw new Error(`No such file: ${url}`);
        return source;
    };
}

test(
    "subImportPatchPropagatesToRoot",
    async () => {
        // root -> a -> b, where only b needs patching. Both a and root must be rewritten to point to patched versions.
        const files: Record<string, string> = {
            "https://example.com/a.js": `import "./b.js";`,
            "https://example.com/b.js": `export const b = "original";`,
        };
        const patchers: SourcePatchImplementation[] = [
            patchImportedModulesRecursively(inMemoryDownloadCallback(files)),
            ["https://example.com/b.js", (scriptData) => { scriptData.source = `export const b = "patched";`; }],
        ];

        const rootScriptData = SourcePatchScriptData.ofModuleSource(`import "./a.js";`, "https://example.com/root.js");
        const sourcePatcher = new SourcePatcher(patchers);
        const rootBlobUrl = await sourcePatcher.patchDataToBlobUrl(rootScriptData);
        assert(rootBlobUrl != null, "Root wasn't patched");

        const aBlobUrl = rootScriptData.source.match(/"(blob:[^"]+)"/)?.[1];
        assert(aBlobUrl != null, `Root doesn't import a blob: ${rootScriptData.source}`);

        const aPatchedSource = await (await fetch(aBlobUrl)).text();
        const bBlobUrl = aPatchedSource.match(/"(blob:[^"]+)"/)?.[1];
        assert(bBlobUrl != null, `a.js doesn't import a blob: ${aPatchedSource}`);

        const bPatchedSource = await (await fetch(bBlobUrl)).text();
        assert(bPatchedSource.includes("patched"), `b.js wasn't patched: ${bPatchedSource}`);
    }
);

test(
    "sharedImportIsPatchedOnce",
    async () => {
        // root -> a -> shared, root -> b -> shared. Both must point to the same patched shared module ("execute once" semantics).
        const files: Record<string, string> = {
            "https://example.com/a.js": `import "./shared.js";`,
            "https://example.com/b.js": `import "./shared.js";`,
            "https://example.com/shared.js": `1`,
        };
        let sharedPatchCount = 0;
        const patchers: SourcePatchImplementation[] = [
            patchImportedModulesRecursively(inMemoryDownloadCallback(files)),
            ["https://example.com/shared.js", (scriptData) => { sharedPatchCount++; scriptData.source += ";"; }],
        ];

        const rootScriptData = SourcePatchScriptData.ofModuleSource(
            `import "./a.js"; import "./b.js";`,
            "https://example.com/root.js",
        );
        const sourcePatcher = new SourcePatcher(patchers);
        await sourcePatcher.patchDataToBlobUrl(rootScriptData);

        const importedBlobUrls = [...rootScriptData.source.matchAll(/"(blob:[^"]+)"/g)].map(match => match[1]);
        assert(importedBlobUrls.length == 2, `Expected both imports to be patched: ${rootScriptData.source}`);

        const sharedBlobUrls = await Promise.all(
            importedBlobUrls.map(async blobUrl => (await (await fetch(blobUrl)).text()).match(/"(blob:[^"]+)"/)?.[1])
        );
        assert(sharedBlobUrls[0] != null && sharedBlobUrls[0] == sharedBlobUrls[1], `Shared module got different blob URLs: ${sharedBlobUrls}`);
        assert(sharedPatchCount == 1, `Shared module was patched ${sharedPatchCount} times`);
    }
);

test(
    "unaffectedImportsAreNotRewritten",
    async () => {
        const files: Record<string, string> = {
            "https://example.com/patched.js": `1`,
            "https://example.com/untouched.js": `2`,
        };
        const patchers: SourcePatchImplementation[] = [
            patchImportedModulesRecursively(inMemoryDownloadCallback(files)),
            ["https://example.com/patched.js", (scriptData) => { scriptData.source += ";"; }],
        ];

        const rootScriptData = SourcePatchScriptData.ofModuleSource(
            `import "./patched.js"; import "./untouched.js";`,
            "https://example.com/root.js",
        );
        const sourcePatcher = new SourcePatcher(patchers);
        await sourcePatcher.patchDataToBlobUrl(rootScriptData);

        assert(rootScriptData.source.includes(`import "./untouched.js"`), `Unaffected import was rewritten: ${rootScriptData.source}`);
        assert(!rootScriptData.source.includes(`"./patched.js"`), `Affected import wasn't rewritten: ${rootScriptData.source}`);
    }
);

test(
    "nothingToPatchReturnsNull",
    async () => {
        const files: Record<string, string> = { "https://example.com/a.js": `1` };
        const patchers: SourcePatchImplementation[] = [
            patchImportedModulesRecursively(inMemoryDownloadCallback(files)),
            ["https://example.com/never-imported.js", () => {}],
        ];

        const rootScriptData = SourcePatchScriptData.ofModuleSource(`import "./a.js";`, "https://example.com/root.js");
        const sourcePatcher = new SourcePatcher(patchers);

        assert(await sourcePatcher.patchDataToBlobUrl(rootScriptData) == null, "Root shouldn't need patching");
        assert(rootScriptData.isSourceClean, "Root source shouldn't have been touched");
    }
);

// KNOWN BUG: An import cycle anywhere in the import graph causes unbounded recursion, even if nothing needs patching.
// The patch condition calls sourcePatcher.needsPatching() on imported modules, which evaluates *all* patch conditions
// (exceptPatchFunctions only filters the results afterwards), including this patcher's own condition for the imported module,
// which then recurses back. Uncomment once fixed.
// test(
//     "importCycleWithNothingToPatchTerminates",
//     async () => {
//         const files: Record<string, string> = {
//             "https://example.com/a.js": `import "./b.js";`,
//             "https://example.com/b.js": `import "./a.js";`,
//         };
//         const patchers: SourcePatchImplementation[] = [
//             patchImportedModulesRecursively(inMemoryDownloadCallback(files)),
//             ["https://example.com/never-imported.js", () => {}],
//         ];
//
//         const rootScriptData = SourcePatchScriptData.ofModuleSource(files["https://example.com/a.js"], "https://example.com/a.js");
//         const sourcePatcher = new SourcePatcher(patchers);
//
//         assert(await sourcePatcher.patchDataToBlobUrl(rootScriptData) == null, "Nothing in the cycle needs patching");
//     }
// );
