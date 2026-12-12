import { assert, test } from "vitest";
import { SourcePatcher, SourcePatchImplementation } from "./patcher";
import { SourcePatchScriptData } from "./data";

test(
    "basicScriptPatchGetsApplied",
    async () => {
        const patch: SourcePatchImplementation = [
            (..._patchConditionArgs) => {
                return true;
            },
            (scriptData, _sourcePatcher) => {
                scriptData.source = `
                    (
                        () => {
                            console.log("Hello, ensloppifyjs!");
                            return true;
                        }
                    )();
                `;
            },
        ];

        const scriptData = SourcePatchScriptData.ofModuleSource(
            `
                (
                    () => {
                        console.log("Hello, world!");
                        return false;
                    }
                )();
            `,
            "https://example.com/",
        );

        const sourcePatcher = new SourcePatcher([patch]);
        const patchedScriptBlobUrl = await sourcePatcher.patchDataToBlobUrl(scriptData);
        assert(patchedScriptBlobUrl != null, "No patches applied");

        const patchedScriptSource = await (await fetch(patchedScriptBlobUrl)).text();
        const evalResult = eval(patchedScriptSource);
        assert(evalResult, `Patched version didn't run, evaluated ${evalResult}`);
    }
);

test(
    "globalRegexPatchConditionIsStateless",
    async () => {
        const patch: SourcePatchImplementation = [/example\.com/g, () => {}];
        const sourcePatcher = new SourcePatcher([patch]);

        for (const scriptName of ["a", "b", "c", "d"]) {
            const scriptData = SourcePatchScriptData.ofModuleSource("1", `https://example.com/${scriptName}.js`);
            assert(await sourcePatcher.needsPatching(scriptData), `Global regex condition didn't match ${scriptName}.js`);
        }
    }
);
