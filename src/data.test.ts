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
        assert(scriptData.key === scriptElement, "Inline script key should be the script element itself");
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
        assert(scriptData.key == expectedUrl);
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
