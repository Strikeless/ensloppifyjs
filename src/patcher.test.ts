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
    "concurrentPatchesOfSameScriptShareBlobUrl",
    async () => {
        let patchFunctionRunCount = 0;
        const patch: SourcePatchImplementation = [
            "https://example.com/shared.js",
            async (scriptData, _sourcePatcher) => {
                patchFunctionRunCount++;
                // Yield so that the concurrent call gets a chance to start before this one finishes.
                await new Promise(resolve => setTimeout(resolve, 10));
                scriptData.source += ";";
            },
        ];

        const sourcePatcher = new SourcePatcher([patch]);
        const newScriptData = () => SourcePatchScriptData.ofModuleSource("1", "https://example.com/shared.js");

        const [firstBlobUrl, secondBlobUrl] = await Promise.all([
            sourcePatcher.patchDataToBlobUrl(newScriptData()),
            sourcePatcher.patchDataToBlobUrl(newScriptData()),
        ]);

        assert(firstBlobUrl != null && secondBlobUrl != null, "Script wasn't patched");
        assert(firstBlobUrl.href == secondBlobUrl.href, `Same script got two blob URLs: ${firstBlobUrl} and ${secondBlobUrl}`);
        assert(patchFunctionRunCount == 1, `Patch function ran ${patchFunctionRunCount} times`);
    }
);
