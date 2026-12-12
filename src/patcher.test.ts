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

test(
    "failedPatchIsNotCached",
    async () => {
        let shouldFail = true;
        const sourcePatcher = new SourcePatcher([
            ["https://example.com/ok.js", (scriptData) => { scriptData.source += ";"; }],
            ["https://example.com/flaky.js", (scriptData) => {
                if (shouldFail) throw new Error("Transient failure");
                scriptData.source += ";";
            }],
        ]);
        const newScriptData = (name: string) => SourcePatchScriptData.ofModuleSource("1", `https://example.com/${name}.js`);

        const okBlobUrl = await sourcePatcher.patchDataToBlobUrl(newScriptData("ok"));
        assert(okBlobUrl != null, "ok.js wasn't patched");

        let firstAttemptFailed = false;
        try {
            await sourcePatcher.patchDataToBlobUrl(newScriptData("flaky"));
        } catch {
            firstAttemptFailed = true;
        }
        assert(firstAttemptFailed, "First patch attempt of flaky.js should have failed");

        shouldFail = false;
        const retriedBlobUrl = await sourcePatcher.patchDataToBlobUrl(newScriptData("flaky"));
        assert(retriedBlobUrl != null, "Retrying a failed patch should patch the script");

        // A failed patch in the past must not prevent revoking the other blob URLs.
        await sourcePatcher.revokePatchedBlobUrls();
        for (const blobUrl of [okBlobUrl, retriedBlobUrl]) {
            const fetchSucceeded = await fetch(blobUrl).then(() => true, () => false);
            assert(!fetchSucceeded, `${blobUrl} wasn't revoked`);
        }
    }
);

test(
    "revokeWithFailedPendingPatchRevokesTheRest",
    async () => {
        const sourcePatcher = new SourcePatcher([
            ["https://example.com/ok.js", (scriptData) => { scriptData.source += ";"; }],
            ["https://example.com/broken.js", async () => {
                await new Promise(resolve => setTimeout(resolve, 10));
                throw new Error("Permanent failure");
            }],
        ]);
        const newScriptData = (name: string) => SourcePatchScriptData.ofModuleSource("1", `https://example.com/${name}.js`);

        // Start a patch that will fail while revoking is in progress.
        const brokenPatch = sourcePatcher.patchDataToBlobUrl(newScriptData("broken")).catch(() => null);
        const okBlobUrl = await sourcePatcher.patchDataToBlobUrl(newScriptData("ok"));
        assert(okBlobUrl != null, "ok.js wasn't patched");

        await sourcePatcher.revokePatchedBlobUrls();
        await brokenPatch;

        const fetchSucceeded = await fetch(okBlobUrl).then(() => true, () => false);
        assert(!fetchSucceeded, "ok.js blob URL wasn't revoked");
    }
);
