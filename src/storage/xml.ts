import { ObjectInfo } from "./types";

const XML_ENTITIES: Record<string, string> = {
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&apos;": "'",
};

export function decodeXmlText(text: string): string {
	return text.replace(/&(?:amp|lt|gt|quot|apos|#x?[0-9a-fA-F]+);/g, (m) => {
		if (XML_ENTITIES[m]) return XML_ENTITIES[m];
		const num = m.startsWith("&#x")
			? parseInt(m.slice(3, -1), 16)
			: parseInt(m.slice(2, -1), 10);
		return Number.isNaN(num) ? m : String.fromCodePoint(num);
	});
}

export function stripEtag(etag: string): string {
	return etag.replace(/^(W\/)?"|"$/g, "");
}

function tagText(block: string, tag: string): string | undefined {
	const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
	return m ? decodeXmlText(m[1]) : undefined;
}

export function parseListXml(xml: string): { objects: ObjectInfo[]; nextToken?: string } {
	const objects: ObjectInfo[] = [];
	const re = /<Contents>([\s\S]*?)<\/Contents>/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(xml)) !== null) {
		const block = m[1];
		const key = tagText(block, "Key");
		if (key === undefined) continue;
		const lastModified = Date.parse(tagText(block, "LastModified") ?? "");
		objects.push({
			key,
			size: Number(tagText(block, "Size") ?? "0"),
			etag: stripEtag(tagText(block, "ETag") ?? ""),
			lastModified: Number.isNaN(lastModified) ? 0 : lastModified,
		});
	}
	const truncated = tagText(xml, "IsTruncated") === "true";
	const nextToken = truncated ? tagText(xml, "NextContinuationToken") : undefined;
	return { objects, nextToken };
}
