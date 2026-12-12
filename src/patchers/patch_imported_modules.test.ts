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
