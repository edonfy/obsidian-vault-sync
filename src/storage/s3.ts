import { requestUrl, RequestUrlResponse } from "obsidian";
import { EMPTY_PAYLOAD_SHA256, encodePath, sha256Hex, signRequest, uriEncode } from "./sigv4";
import { parseListXml, stripEtag } from "./xml";
import {
	GetResult,
	HeadResult,
	ObjectInfo,
	PreconditionFailedError,
	PutOptions,
	RemoteMeta,
	StorageAdapter,
	StorageError,
} from "./types";

export interface S3Config {
	/** e.g. https://<account-id>.r2.cloudflarestorage.com */
	endpoint: string;
	bucket: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
}

interface S3Response {
	status: number;
	headers: Record<string, string>;
	body: Uint8Array;
	text: string;
}

export class S3Adapter implements StorageAdapter {
	private readonly host: string;
	private readonly endpoint: string;

	constructor(private readonly cfg: S3Config) {
		this.endpoint = cfg.endpoint.replace(/\/+$/, "");
		this.host = new URL(this.endpoint).host;
	}

	async list(prefix: string, maxKeys?: number): Promise<ObjectInfo[]> {
		const result: ObjectInfo[] = [];
		let token: string | undefined;
		do {
			const query: Record<string, string> = { "list-type": "2", prefix };
			if (maxKeys !== undefined) query["max-keys"] = String(maxKeys);
			if (token) query["continuation-token"] = token;
			const res = await this.request("GET", "", query);
			if (res.status !== 200) throw this.asError("list", prefix, res);
			const page = parseListXml(res.text);
			result.push(...page.objects);
			token = page.nextToken;
			if (maxKeys !== undefined && result.length >= maxKeys) break;
		} while (token);
		return result;
	}

	async head(key: string): Promise<HeadResult | null> {
		const res = await this.request("HEAD", key, {});
		if (res.status === 404) return null;
		if (res.status !== 200) throw this.asError("head", key, res);
		return {
			etag: stripEtag(header(res, "etag")),
			size: Number(header(res, "content-length") || "0"),
			meta: readMeta(res),
		};
	}

	async get(key: string): Promise<GetResult | null> {
		const res = await this.request("GET", key, {});
		if (res.status === 404) return null;
		if (res.status !== 200) throw this.asError("get", key, res);
		return {
			data: res.body,
			etag: stripEtag(header(res, "etag")),
			meta: readMeta(res),
		};
	}

	async put(key: string, data: Uint8Array, opts?: PutOptions): Promise<{ etag: string }> {
		const headers: Record<string, string> = {
			"content-type": opts?.contentType ?? "application/octet-stream",
		};
		if (opts?.meta?.sha256) headers["x-amz-meta-sha256"] = opts.meta.sha256;
		if (opts?.meta?.mtime !== undefined) headers["x-amz-meta-mtime"] = String(opts.meta.mtime);
		if (opts?.ifMatch) headers["if-match"] = `"${opts.ifMatch}"`;
		if (opts?.ifNoneMatch) headers["if-none-match"] = opts.ifNoneMatch;

		let res = await this.request("PUT", key, {}, data, headers);
		if (res.status === 501 && (opts?.ifMatch || opts?.ifNoneMatch)) {
			// Backend does not implement conditional writes; retry unconditioned.
			delete headers["if-match"];
			delete headers["if-none-match"];
			res = await this.request("PUT", key, {}, data, headers);
		}
		if (res.status === 412) throw new PreconditionFailedError(key);
		if (res.status !== 200) throw this.asError("put", key, res);
		return { etag: stripEtag(header(res, "etag")) };
	}

	async copy(srcKey: string, dstKey: string): Promise<void> {
		const source = `/${uriEncode(this.cfg.bucket, true)}/${encodePath(srcKey)}`;
		const res = await this.request("PUT", dstKey, {}, undefined, {
			"x-amz-copy-source": source,
		});
		// S3 CopyObject can return 200 with an <Error> body.
		if (res.status !== 200 || res.text.includes("<Error>")) {
			throw this.asError("copy", `${srcKey} -> ${dstKey}`, res);
		}
	}

	async delete(key: string): Promise<void> {
		const res = await this.request("DELETE", key, {});
		if (res.status !== 204 && res.status !== 200 && res.status !== 404) {
			throw this.asError("delete", key, res);
		}
	}

	private async request(
		method: string,
		key: string,
		query: Record<string, string>,
		body?: Uint8Array,
		extraHeaders: Record<string, string> = {}
	): Promise<S3Response> {
		const path = `/${uriEncode(this.cfg.bucket, true)}${key ? "/" + encodePath(key) : ""}`;
		const payloadHash = body ? await sha256Hex(body) : EMPTY_PAYLOAD_SHA256;
		const headers = await signRequest({
			method,
			host: this.host,
			path,
			query,
			headers: extraHeaders,
			payloadHash,
			accessKeyId: this.cfg.accessKeyId,
			secretAccessKey: this.cfg.secretAccessKey,
			region: this.cfg.region,
		});

		const qs = Object.keys(query)
			.sort()
			.map((k) => `${uriEncode(k, true)}=${uriEncode(query[k], true)}`)
			.join("&");
		const url = `${this.endpoint}${path}${qs ? "?" + qs : ""}`;

		let res: RequestUrlResponse;
		try {
			res = await requestUrl({
				url,
				method,
				headers,
				body: body ? toArrayBuffer(body) : undefined,
				throw: false,
			});
		} catch (e) {
			throw new StorageError(`Network error on ${method} ${key || "/"}: ${String(e)}`, 0);
		}

		const lowered: Record<string, string> = {};
		for (const [k, v] of Object.entries(res.headers ?? {})) lowered[k.toLowerCase()] = v;
		return {
			status: res.status,
			headers: lowered,
			body: new Uint8Array(res.arrayBuffer ?? new ArrayBuffer(0)),
			text: safeText(res),
		};
	}

	private asError(op: string, key: string, res: S3Response): StorageError {
		const detail = res.text ? `: ${res.text.slice(0, 300)}` : "";
		return new StorageError(`S3 ${op} "${key}" failed with HTTP ${res.status}${detail}`, res.status);
	}
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
	if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
		return data.buffer as ArrayBuffer;
	}
	return data.slice().buffer as ArrayBuffer;
}

function safeText(res: RequestUrlResponse): string {
	try {
		return res.text ?? "";
	} catch {
		return "";
	}
}

function header(res: S3Response, name: string): string {
	return res.headers[name] ?? "";
}

function readMeta(res: S3Response): RemoteMeta {
	const meta: RemoteMeta = {};
	const sha = header(res, "x-amz-meta-sha256");
	if (sha) meta.sha256 = sha;
	const mtime = header(res, "x-amz-meta-mtime");
	if (mtime) meta.mtime = Number(mtime);
	return meta;
}

