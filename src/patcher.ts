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
        if (this.patchedBlobUrlPromises.has(scriptData.key)) {
            // Either this script has already been patched, or it is currently being patched concurrently.
            // Reuse the patch we already have (or will soon have) to retain the "execute once" behavior of modules.
            // This also acts as a nice optimization, since we're not repatching scripts for no reason.
            return await this.patchedBlobUrlPromises.get(scriptData.key);
        }

        const newlyPatchedScriptBlobUrlPromise = this.patchDataToBlobUrlUncached(scriptData);
        this.patchedBlobUrlPromises.set(scriptData.key, newlyPatchedScriptBlobUrlPromise);

        return await newlyPatchedScriptBlobUrlPromise;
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
        for (const patchedScriptBlobUrlPromise of this.patchedBlobUrlPromises.values()) {
            const patchedScriptBlobUrl = await patchedScriptBlobUrlPromise;

            if (patchedScriptBlobUrl == null) {
                // This script didn't need any patching/fixing, so there's no blob URL to a patched version.
                continue;
            }

            URL.revokeObjectURL(patchedScriptBlobUrl.href);
        }

        // Now that all the blob URLs to the patched scripts have been revoked, there's no need to hold onto these invalid URLs.
        // Clear the map to make sure that we don't keep using these now unusable URLs if more scripts are patched with this instance.
        this.patchedBlobUrlPromises.clear();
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
