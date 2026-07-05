const encoder = new TextEncoder();

export const EMPTY_PAYLOAD_SHA256 =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface SignParams {
	method: string;
	host: string;
	/** Canonical path, already URI-encoded, starting with "/". */
	path: string;
	query: Record<string, string>;
	/** Extra headers to sign (content-type, x-amz-meta-*). Keys case-insensitive. */
	headers: Record<string, string>;
	payloadHash: string;
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
	service?: string;
	now?: Date;
}

/** RFC 3986 encoding as required by SigV4 (everything except unreserved chars). */
export function uriEncode(input: string, encodeSlash: boolean): string {
	let out = "";
	for (const ch of input) {
		if (/^[A-Za-z0-9\-._~]$/.test(ch)) {
			out += ch;
		} else if (ch === "/" && !encodeSlash) {
			out += ch;
		} else {
			for (const b of encoder.encode(ch)) {
				out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
			}
		}
	}
	return out;
}

export function encodePath(path: string): string {
	return uriEncode(path, false);
}

function hex(bytes: Uint8Array): string {
	let out = "";
	for (const b of bytes) out += b.toString(16).padStart(2, "0");
	return out;
}

async function hmac(key: Uint8Array, data: string): Promise<Uint8Array> {
	const cryptoKey = await crypto.subtle.importKey(
		"raw",
		key as BufferSource,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"]
	);
	const sig = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
	return new Uint8Array(sig);
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
	const bytes = typeof data === "string" ? encoder.encode(data) : data;
	const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
	return hex(new Uint8Array(digest));
}

function toAmzDate(d: Date): string {
	return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * Signs a request and returns the full header set to send:
 * caller-provided headers plus x-amz-date, x-amz-content-sha256 and authorization.
 * The "host" header is signed but not returned (the HTTP client sets it).
 */
export async function signRequest(p: SignParams): Promise<Record<string, string>> {
	const service = p.service ?? "s3";
	const amzDate = toAmzDate(p.now ?? new Date());
	const dateStamp = amzDate.slice(0, 8);

	const signable: Record<string, string> = { host: p.host };
	for (const [k, v] of Object.entries(p.headers)) {
		signable[k.toLowerCase()] = v.trim().replace(/\s+/g, " ");
	}
	signable["x-amz-content-sha256"] = p.payloadHash;
	signable["x-amz-date"] = amzDate;

	const headerNames = Object.keys(signable).sort();
	const canonicalHeaders = headerNames.map((h) => `${h}:${signable[h]}\n`).join("");
	const signedHeaders = headerNames.join(";");

	const canonicalQuery = Object.keys(p.query)
		.sort()
		.map((k) => `${uriEncode(k, true)}=${uriEncode(p.query[k], true)}`)
		.join("&");

	const canonicalRequest = [
		p.method,
		p.path,
		canonicalQuery,
		canonicalHeaders,
		signedHeaders,
		p.payloadHash,
	].join("\n");

	const scope = `${dateStamp}/${p.region}/${service}/aws4_request`;
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		await sha256Hex(canonicalRequest),
	].join("\n");

	let key = await hmac(encoder.encode("AWS4" + p.secretAccessKey), dateStamp);
	key = await hmac(key, p.region);
	key = await hmac(key, service);
	key = await hmac(key, "aws4_request");
	const signature = hex(await hmac(key, stringToSign));

	const authorization =
		`AWS4-HMAC-SHA256 Credential=${p.accessKeyId}/${scope}, ` +
		`SignedHeaders=${signedHeaders}, Signature=${signature}`;

	return {
		...p.headers,
		"x-amz-content-sha256": p.payloadHash,
		"x-amz-date": amzDate,
		authorization,
	};
}
