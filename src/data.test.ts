import { assert, test } from "vitest";
import { SourcePatchScriptData } from "./data";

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
