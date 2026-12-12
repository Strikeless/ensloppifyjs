import { assert, test } from "vitest";
import { SourcePatcher, SourcePatchImplementation } from "../patcher";
import { resolveRelativeImports } from "./resolve_relative_imports";
import { SourcePatchScriptData } from "../data";

test(
    "relativeImportIsPatchedCorrectly",
    async () => {
        const patchers: SourcePatchImplementation[] = [
            resolveRelativeImports(),
        ];

        const scriptData = SourcePatchScriptData.ofModuleSource(
            `import { foo } from "./bar";`,
            "https://example.com/scripts/",
        )

        const sourcePatcher = new SourcePatcher(patchers);
        const patchedSourceBlobUrl = await sourcePatcher.patchDataToBlobUrl(scriptData);
        const patchedSource = await (await fetch(patchedSourceBlobUrl!)).text();

        console.log(patchedSource);
        assert(patchedSource == `import { foo } from "https://example.com/scripts/bar";`, "Import in source was not patched correctly")
    }
);
