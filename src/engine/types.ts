export interface BaseRecord {
	/** SHA-256 of the local content at last successful sync. */
	hash: string;
	/** Remote ETag at last successful sync. */
	etag: string;
	mtime: number;
	size: number;
}

export type BaseState = Record<string, BaseRecord>;

export interface LocalFile {
	path: string;
	mtime: number;
	size: number;
}

export interface VaultPort {
	listFiles(): Promise<LocalFile[]>;
	read(path: string): Promise<Uint8Array>;
	/** Writes (creating parent folders as needed) and returns the fresh stat. */
	write(path: string, data: Uint8Array): Promise<LocalFile>;
	remove(path: string): Promise<void>;
	exists(path: string): Promise<boolean>;
}

export interface StatePort {
	load(): Promise<BaseState>;
	save(state: BaseState): Promise<void>;
}

/**
 * Cache of last-synced *content* for mergeable text files — the common
 * ancestor that diff3 needs (the base snapshot only stores hashes).
 * Best-effort: a missing or stale entry disables merging for that file,
 * never correctness.
 */
export interface ShadowPort {
	get(path: string): Promise<Uint8Array | null>;
	put(path: string, data: Uint8Array): Promise<void>;
	remove(path: string): Promise<void>;
}
