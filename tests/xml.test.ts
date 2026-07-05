import { describe, expect, it } from "vitest";
import { decodeXmlText, parseListXml } from "../src/storage/xml";
import { isSafeVaultPath } from "../src/engine/sync";

describe("parseListXml", () => {
	it("parses keys, sizes, etags and pagination token", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
	<IsTruncated>true</IsTruncated>
	<NextContinuationToken>tok123</NextContinuationToken>
	<Contents>
		<Key>vault/objects/notes/a &amp; b.md</Key>
		<LastModified>2026-07-05T12:00:00.000Z</LastModified>
		<Size>42</Size>
		<ETag>&quot;abc123&quot;</ETag>
	</Contents>
	<Contents>
		<Key>vault/objects/日记.md</Key>
		<Size>7</Size>
		<ETag>"def456"</ETag>
	</Contents>
</ListBucketResult>`;
		const page = parseListXml(xml);
		expect(page.objects).toEqual([
			{
				key: "vault/objects/notes/a & b.md",
				size: 42,
				etag: "abc123",
				lastModified: Date.parse("2026-07-05T12:00:00.000Z"),
			},
			{ key: "vault/objects/日记.md", size: 7, etag: "def456", lastModified: 0 },
		]);
		expect(page.nextToken).toBe("tok123");
	});

	it("returns no token when not truncated", () => {
		const xml = `<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>`;
		expect(parseListXml(xml)).toEqual({ objects: [], nextToken: undefined });
	});
});

describe("decodeXmlText", () => {
	it("decodes named and numeric entities", () => {
		expect(decodeXmlText("a&amp;b &lt;c&gt; &#x41;&#66;")).toBe("a&b <c> AB");
	});
});

describe("isSafeVaultPath", () => {
	it("accepts normal nested paths", () => {
		expect(isSafeVaultPath("notes/daily/2026-07-05.md")).toBe(true);
	});
	it("rejects traversal and absolute paths", () => {
		expect(isSafeVaultPath("../evil.md")).toBe(false);
		expect(isSafeVaultPath("a/../b.md")).toBe(false);
		expect(isSafeVaultPath("/etc/passwd")).toBe(false);
		expect(isSafeVaultPath("a\\b.md")).toBe(false);
		expect(isSafeVaultPath("")).toBe(false);
	});
});
