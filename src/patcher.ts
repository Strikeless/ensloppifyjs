import { SourcePatchScriptData, type SourcePatchScriptDataKey } from "./data";

export type SourcePatchCondition = string
    | RegExp
    | ((scriptData: SourcePatchScriptData, sourcePatcher: SourcePatcher) => boolean | Promise<boolean>);
export type SourcePatchFunction = (scriptData: SourcePatchScriptData, sourcePatcher: SourcePatcher) => void | Promise<void>;
export type SourcePatchImplementation = [SourcePatchCondition, SourcePatchFunction];

export type SourceDownloadCallback = (sourceOriginUrl: string) => string | Promise<string>;

export class SourcePatcher {
    private patchImplementations: SourcePatchImplementation[];
    private patchedBlobUrlPromises: Map<SourcePatchScriptDataKey, Promise<URL | null>> = new Map();
    private matchingPatchFunctionsCache: Map<SourcePatchScriptDataKey, SourcePatchFunction[]> = new Map();

    constructor(patchImplementations: SourcePatchImplementation[]) {
        this.patchImplementations = patchImplementations;
    }

    public async patchScriptElementToBlobUrl(
        scriptElement: HTMLScriptElement,
        srcDownloadCallback: SourceDownloadCallback,
    ): Promise<URL | null> {
        const scriptData = await SourcePatchScriptData.ofScriptElement(scriptElement, srcDownloadCallback);
        return await this.patchDataToBlobUrl(scriptData);
    }

    public async patchDataToBlobUrl(scriptData: SourcePatchScriptData): Promise<URL | null> {
        const existingPatchedScriptBlobUrlPromise = this.patchedBlobUrlPromises.get(scriptData.key);
        if (typeof existingPatchedScriptBlobUrlPromise != "undefined") {
            // Either this script has already been patched, or it is currently being patched concurrently.
            // Reuse the patch we already have (or will soon have) to retain the "execute once" behavior of modules.
            // This also acts as a nice optimization, since we're not repatching scripts for no reason.
            return await existingPatchedScriptBlobUrlPromise;
        }

        const newlyPatchedScriptBlobUrlPromise = this.patchDataToBlobUrlUncached(scriptData);
        this.patchedBlobUrlPromises.set(scriptData.key, newlyPatchedScriptBlobUrlPromise);

        try {
            return await newlyPatchedScriptBlobUrlPromise;
        } catch (error) {
            // Don't cache failures (e.g. a failed download), so that patching this script can be retried later.
            // Only remove our own entry though, the map may have been cleared and repopulated in the meantime.
            if (this.patchedBlobUrlPromises.get(scriptData.key) === newlyPatchedScriptBlobUrlPromise) {
                this.patchedBlobUrlPromises.delete(scriptData.key);
            }
            throw error;
        }
    }

    private async patchDataToBlobUrlUncached(scriptData: SourcePatchScriptData): Promise<URL | null> {
        const newlyPatchedScriptSource = await this.getPatchedSource(scriptData);

        if (newlyPatchedScriptSource == null) {
            // This script didn't require any patching.
            return null;
        }

        return new URL(
            URL.createObjectURL(
                new Blob(
                    [newlyPatchedScriptSource],
                    { type: "text/javascript" }
                )
            )
        );
    }

    public async revokePatchedBlobUrls() {
        // Take the current patches and clear the map right away (before awaiting anything), so that scripts patched
        // while we're revoking get a fresh, valid blob URL instead of reusing one that is about to be revoked.
        const patchedScriptBlobUrlPromises = [...this.patchedBlobUrlPromises.values()];
        this.patchedBlobUrlPromises.clear();

        // Use allSettled so that a failed patch doesn't stop the rest from being revoked.
        // Failed patches have no blob URL to revoke, and their error has already been thrown to whoever requested the patch.
        const patchResults = await Promise.allSettled(patchedScriptBlobUrlPromises);

        for (const patchResult of patchResults) {
            if (patchResult.status == "rejected" || patchResult.value == null) {
                // This script failed to be patched or didn't need any patching/fixing, so there's no blob URL to a patched version.
                continue;
            }

            URL.revokeObjectURL(patchResult.value.href);
        }
    }

    public async needsPatching(
        scriptData: SourcePatchScriptData,
        options: {
            exceptPatchFunctions: SourcePatchFunction[],
        } = {
            exceptPatchFunctions: [],
        }
    ): Promise<boolean> {
        const matchingPatchFunctions = await this.getMatchingPatchFunctions(scriptData, options);
        return matchingPatchFunctions.length > 0;
    }

    public async getMatchingPatchFunctions(
        scriptData: SourcePatchScriptData,
        options: {
            exceptPatchFunctions: SourcePatchFunction[],
        } = {
            exceptPatchFunctions: [],
        }
    ): Promise<SourcePatchFunction[]> {
        const allMatchingPatchFunctions = await this.getAllMatchingPatchFunctions(scriptData);

        return allMatchingPatchFunctions
            .filter(patchFunction => !options.exceptPatchFunctions.includes(patchFunction));
    }

    private async getAllMatchingPatchFunctions(scriptData: SourcePatchScriptData) {
        // See if we've already tested for matching patch functions and use past results if we have.
        // This must be cached since function patch conditions could A) be slow, and B) be non-deterministic, which would cause bugs without caching.
        // The core API by itself only checks matching patch functions once, but patch conditions are allowed to test for other matching patch conditions.
        const cachedMatchingPatchFunctions = this.matchingPatchFunctionsCache.get(scriptData.key);
        if (typeof cachedMatchingPatchFunctions != "undefined") return cachedMatchingPatchFunctions;

        const testPatchCondition = async (patchCondition: SourcePatchCondition) => {
            if (patchCondition instanceof RegExp) {
                // RegExp.test is stateful for global/sticky regexes (it continues from lastIndex), which would make
                // the condition alternate between matching and not matching across scripts. Always test from the start.
                patchCondition.lastIndex = 0;
                return patchCondition.test(scriptData.sourceOriginCanonicalUrl);
            }
            if (typeof patchCondition == "string") {
                return scriptData.sourceOriginCanonicalUrl.includes(patchCondition);
            }
            if (typeof patchCondition == "function") {
                return await patchCondition(scriptData, this);
            };
        };

        const testedPatchFunctions = await Promise.all(
            this.patchImplementations
                .map(
                    async ([patchCondition, patchFunction]) => ({
                        patchConditionMatches: await testPatchCondition(patchCondition),
                        patchFunction: patchFunction,
                    })
                )
        );

        const matchingPatchFunctions = testedPatchFunctions
            .filter(testedPatchFunction => testedPatchFunction.patchConditionMatches)
            .map(testedPatchFunction => testedPatchFunction.patchFunction);

        this.matchingPatchFunctionsCache.set(scriptData.key, matchingPatchFunctions);
        return matchingPatchFunctions;
    }

    private async getPatchedSource(scriptData: SourcePatchScriptData): Promise<string | null> {
        const matchingPatchFunctions = await this.getMatchingPatchFunctions(scriptData);
        if (matchingPatchFunctions.length == 0) {
            // There is nothing to patch in this source, so tell the patcher to keep using the original script instead.
            return null;
        }

        // Apply all patcher functions to the source (in the same order as the patcher functions were defined).
        for (const patchFunction of matchingPatchFunctions) {
            await patchFunction(scriptData, this);
        }

        return scriptData.source;
    }
}
