export interface ObjectInfo {
	key: string;
	size: number;
	etag: string;
	/** Server-side last-modified time, epoch ms (0 when unknown). */
	lastModified: number;
}

export interface RemoteMeta {
	sha256?: string;
	mtime?: number;
}

export interface HeadResult {
	etag: string;
	size: number;
	meta: RemoteMeta;
}

export interface GetResult {
	data: Uint8Array;
	etag: string;
	meta: RemoteMeta;
}

export interface PutOptions {
	meta?: RemoteMeta;
	contentType?: string;
	/** Only overwrite if the current remote ETag matches. */
	ifMatch?: string;
	/** "*" = only create if the key does not exist yet. */
	ifNoneMatch?: string;
}

export interface StorageAdapter {
	/** Lists all objects under the prefix (paginates internally). */
	list(prefix: string, maxKeys?: number): Promise<ObjectInfo[]>;
	head(key: string): Promise<HeadResult | null>;
	get(key: string): Promise<GetResult | null>;
	put(key: string, data: Uint8Array, opts?: PutOptions): Promise<{ etag: string }>;
	delete(key: string): Promise<void>;
	/** Server-side copy (S3 CopyObject) — no download round-trip. */
	copy(srcKey: string, dstKey: string): Promise<void>;
}

export class StorageError extends Error {
	constructor(message: string, public readonly status: number) {
		super(message);
		this.name = "StorageError";
	}
}

/** Another writer changed the object since we last saw it (HTTP 412). */
export class PreconditionFailedError extends StorageError {
	constructor(key: string) {
		super(`Precondition failed for ${key}`, 412);
		this.name = "PreconditionFailedError";
	}
}
