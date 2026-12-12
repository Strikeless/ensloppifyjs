import { assert, test } from "vitest";
import { SourcePatchScriptData } from "./data";

test(
    "astCache_preservesIsAstLoose",
    () => {
        SourcePatchScriptData.enableAstCache();
        try {
            const url = "https://example.com/loose.js";
            const invalidSource = `let = = ;`;

            const first = SourcePatchScriptData.ofModuleSource(invalidSource, url);
            first.parseAstIfOutdated();
            assert(first.isAstLoose === true, "Invalid source should have been parsed loosely");

            const second = SourcePatchScriptData.ofModuleSource(invalidSource, url);
            assert(!second.isAstOutdated, "AST should have been taken from the cache");
            assert(second.isAstLoose === true, `Cached AST should keep its looseness, got ${second.isAstLoose}`);
        } finally {
            SourcePatchScriptData.disableAstCache();
        }
    }
);
