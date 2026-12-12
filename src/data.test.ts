import { assert, test } from "vitest";
import { SourcePatchScriptData } from "./data";

test(
    "ofScriptElement_inlineScriptIsNotDownloaded",
    async () => {
        const scriptElement = document.createElement("script");
        scriptElement.textContent = `console.log("inline");`;

        const downloadedUrls: string[] = [];
        const scriptData = await SourcePatchScriptData.ofScriptElement(
            scriptElement,
            (url) => { downloadedUrls.push(url); return "/* downloaded */"; },
        );

        assert(downloadedUrls.length == 0, `Inline script was downloaded from ${downloadedUrls}`);
        assert(scriptData.source == scriptElement.textContent, `Unexpected source: ${scriptData.source}`);
        assert(scriptData.sourceOriginCanonicalUrl == document.URL, "Inline script origin should be the document URL");
    }
);

test(
    "ofScriptElement_srcScriptIsDownloaded",
    async () => {
        const scriptElement = document.createElement("script");
        scriptElement.src = "./foo.js";

        const expectedUrl = new URL("./foo.js", document.baseURI).href;
        const downloadedUrls: string[] = [];
        const scriptData = await SourcePatchScriptData.ofScriptElement(
            scriptElement,
            (url) => { downloadedUrls.push(url); return "/* downloaded */"; },
        );

        assert(downloadedUrls.length == 1 && downloadedUrls[0] == expectedUrl, `Unexpected downloads: ${downloadedUrls}`);
        assert(scriptData.source == "/* downloaded */");
    }
);

test(
    "ofScriptElement_inlineScriptsHaveDistinctKeys",
    async () => {
        const first = document.createElement("script");
        first.textContent = "1";
        const second = document.createElement("script");
        second.textContent = "2";

        const download = () => { throw new Error("Inline scripts must not be downloaded"); };
        const firstData = await SourcePatchScriptData.ofScriptElement(first, download);
        const secondData = await SourcePatchScriptData.ofScriptElement(second, download);

        assert(firstData.key !== secondData.key, "Two inline scripts in the same document must not share a key");
    }
);

test(
    "astCache_reusesCachedAstAndLooseness",
    () => {
        SourcePatchScriptData.enableAstCache();
        try {
            const cases = [
                { url: "https://example.com/strict.js", source: `export const foo = 1;`, expectedLoose: false },
                { url: "https://example.com/loose.js", source: `let = = ;`, expectedLoose: true },
            ];

            for (const { url, source, expectedLoose } of cases) {
                const first = SourcePatchScriptData.ofModuleSource(source, url);
                const firstAst = first.parseAstIfOutdated();
                assert(first.isAstLoose === expectedLoose, `${url}: expected isAstLoose ${expectedLoose}, got ${first.isAstLoose}`);

                const second = SourcePatchScriptData.ofModuleSource(source, url);
                assert(!second.isAstOutdated, `${url}: AST should have been taken from the cache`);
                assert(second.ast === firstAst, `${url}: cached AST should be the same AST that was parsed earlier`);
                assert(second.isAstLoose === expectedLoose, `${url}: cached AST should keep its looseness, got ${second.isAstLoose}`);
            }
        } finally {
            SourcePatchScriptData.disableAstCache();
        }
    }
);

test(
    "astCache_doesNotCacheDirtySource",
    () => {
        SourcePatchScriptData.enableAstCache();
        try {
            const url = "https://example.com/dirty.js";

            const first = SourcePatchScriptData.ofModuleSource(`1`, url);
            first.source = `2`;
            first.parseAstIfOutdated();

            const second = SourcePatchScriptData.ofModuleSource(`1`, url);
            assert(second.isAstOutdated, "AST of a modified source must not be cached");
            assert(second.ast == null, "AST of a modified source must not be cached");
        } finally {
            SourcePatchScriptData.disableAstCache();
        }
    }
);

test(
    "astCache_disabledByDefault",
    () => {
        const url = "https://example.com/uncached.js";

        SourcePatchScriptData.ofModuleSource(`1`, url).parseAstIfOutdated();
        const second = SourcePatchScriptData.ofModuleSource(`1`, url);

        assert(second.isAstOutdated && second.ast == null, "AST shouldn't be cached while the cache is disabled");
    }
);
