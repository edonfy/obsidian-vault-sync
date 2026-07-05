import { describe, expect, it } from "vitest";
import { EMPTY_PAYLOAD_SHA256, encodePath, signRequest, uriEncode } from "../src/storage/sigv4";

// Official example from the AWS S3 SigV4 documentation
// ("Authenticating Requests: Using the Authorization Header — GET object").
const ACCESS_KEY = "AKIAIOSFODNN7EXAMPLE";
const SECRET_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

describe("signRequest", () => {
	it("matches the AWS documentation GET-object example", async () => {
		const headers = await signRequest({
			method: "GET",
			host: "examplebucket.s3.amazonaws.com",
			path: "/test.txt",
			query: {},
			headers: { range: "bytes=0-9" },
			payloadHash: EMPTY_PAYLOAD_SHA256,
			accessKeyId: ACCESS_KEY,
			secretAccessKey: SECRET_KEY,
			region: "us-east-1",
			now: new Date("2013-05-24T00:00:00Z"),
		});
		expect(headers["x-amz-date"]).toBe("20130524T000000Z");
		expect(headers.authorization).toBe(
			"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
				"SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
				"Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
		);
	});

	it("matches the AWS documentation GET-bucket-lifecycle example", async () => {
		const headers = await signRequest({
			method: "GET",
			host: "examplebucket.s3.amazonaws.com",
			path: "/",
			query: { lifecycle: "" },
			headers: {},
			payloadHash: EMPTY_PAYLOAD_SHA256,
			accessKeyId: ACCESS_KEY,
			secretAccessKey: SECRET_KEY,
			region: "us-east-1",
			now: new Date("2013-05-24T00:00:00Z"),
		});
		expect(headers.authorization).toBe(
			"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
				"SignedHeaders=host;x-amz-content-sha256;x-amz-date, " +
				"Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543"
		);
	});
});

describe("uriEncode", () => {
	it("keeps unreserved characters", () => {
		expect(uriEncode("AZaz09-._~", true)).toBe("AZaz09-._~");
	});
	it("encodes reserved characters, uppercase hex", () => {
		expect(uriEncode("a b+c*d('!)", true)).toBe("a%20b%2Bc%2Ad%28%27%21%29");
	});
	it("encodes UTF-8 multibyte characters", () => {
		expect(uriEncode("笔记", true)).toBe("%E7%AC%94%E8%AE%B0");
	});
	it("keeps slashes only when asked", () => {
		expect(uriEncode("a/b", false)).toBe("a/b");
		expect(uriEncode("a/b", true)).toBe("a%2Fb");
	});
	it("encodePath keeps separators and encodes segments", () => {
		expect(encodePath("/notes/日记 2026.md")).toBe("/notes/%E6%97%A5%E8%AE%B0%202026.md");
	});
});
