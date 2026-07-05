import { StorageAdapter } from "../storage/types";

export interface VersionPolicy {
	maxPerFile: number;
	maxAgeDays: number;
}

export interface VersionEntry {
	key: string;
	timestamp: number;
	size: number;
}

export function versionsPrefix(remoteRoot: string, path: string): string {
	return `${remoteRoot}versions/${path}/`;
}

export function versionKey(remoteRoot: string, path: string, timestamp: number, etag: string): string {
	return `${versionsPrefix(remoteRoot, path)}${String(timestamp).padStart(13, "0")}-${etag.slice(0, 8)}`;
}

/** Versions of one file, newest first. */
export async function listVersions(
	storage: StorageAdapter,
	remoteRoot: string,
	path: string
): Promise<VersionEntry[]> {
	const prefix = versionsPrefix(remoteRoot, path);
	const entries = await storage.list(prefix);
	return entries
		.map((o) => ({
			key: o.key,
			timestamp: Number(o.key.slice(prefix.length).split("-")[0]),
			size: o.size,
		}))
		.filter((v) => Number.isFinite(v.timestamp))
		.sort((a, b) => b.timestamp - a.timestamp);
}

/** Deletes versions beyond the per-file count or older than the age limit. */
export async function pruneVersions(
	storage: StorageAdapter,
	remoteRoot: string,
	path: string,
	policy: VersionPolicy,
	now: number
): Promise<void> {
	const versions = await listVersions(storage, remoteRoot, path);
	const cutoff = now - policy.maxAgeDays * 24 * 60 * 60 * 1000;
	for (let i = 0; i < versions.length; i++) {
		if (i >= policy.maxPerFile || versions[i].timestamp < cutoff) {
			await storage.delete(versions[i].key).catch(() => {});
		}
	}
}
