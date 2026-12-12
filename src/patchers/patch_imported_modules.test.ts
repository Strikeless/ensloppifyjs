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
