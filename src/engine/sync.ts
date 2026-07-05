import { PreconditionFailedError, StorageAdapter } from "../storage/types";
import { sha256Hex } from "../storage/sigv4";
import { isMergeablePath, MERGE_MAX_SIZE, mergeText } from "./merge";
import { Action, plan, PlannerLocal, PlannerRemote, PlannerTombstone } from "./planner";
import { BaseState, ShadowPort, StatePort, VaultPort } from "./types";
import { pruneVersions, versionKey, VersionPolicy } from "./versions";

export interface SyncOptions {
	vault: VaultPort;
	storage: StorageAdapter;
	state: StatePort;
	/** Prefix inside the bucket for this vault: "" or "some/prefix/". */
	remoteRoot: string;
	/** Enables markdown auto-merge when provided. */
	shadow?: ShadowPort;
	/** Files larger than this (bytes) are excluded from sync entirely. */
	maxFileSize?: number;
	/** Selective sync: paths matching this are excluded from sync entirely. */
	ignore?: (path: string) => boolean;
	/** Keeps old object versions under versions/ before overwrite/delete. */
	versions?: VersionPolicy;
	concurrency?: number;
	log?: (msg: string) => void;
	/** Injectable clock for tests. */
	now?: () => number;
}

export interface SyncResult {
	uploaded: number;
	downloaded: number;
	deletedLocal: number;
	deletedRemote: number;
	/** Concurrent edits merged cleanly via diff3 (no conflict copy). */
	merged: number;
	/** Local paths where the remote version was preserved as a "(conflict …)" copy. */
	conflictCopies: string[];
	/** Paths left untouched this round (lost a write race); retried next sync. */
	conflicts: string[];
	/** Paths excluded because they exceed the size limit. */
	skipped: string[];
	/** Count of paths excluded by selective-sync rules. */
	ignored: number;
	errors: { path: string; message: string }[];
}

export const FORMAT_VERSION = 1;
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

interface SyncContext {
	opts: SyncOptions;
	objectsRoot: string;
	tombstonesRoot: string;
	remoteRoot: string;
	base: BaseState;
	localByPath: Map<string, PlannerLocal>;
	result: SyncResult;
	now: () => number;
}

export async function runSync(opts: SyncOptions): Promise<SyncResult> {
	const log = opts.log ?? (() => {});
	const now = opts.now ?? Date.now;
	const maxFileSize = opts.maxFileSize ?? Infinity;
	const objectsRoot = `${opts.remoteRoot}objects/`;
	const tombstonesRoot = `${opts.remoteRoot}tombstones/`;
	const result: SyncResult = {
		uploaded: 0,
		downloaded: 0,
		deletedLocal: 0,
		deletedRemote: 0,
		merged: 0,
		conflictCopies: [],
		conflicts: [],
		skipped: [],
		ignored: 0,
		errors: [],
	};

	await ensureRemoteConfig(opts.storage, opts.remoteRoot);

	const base = await opts.state.load();
	const oversized = new Set<string>();
	const ignored = new Set<string>();
	const isIgnored = (path: string): boolean => {
		if (!opts.ignore?.(path)) return false;
		ignored.add(path);
		return true;
	};

	log("Scanning vault…");
	const localFiles = await opts.vault.listFiles();
	const locals: PlannerLocal[] = [];
	for (const f of localFiles) {
		if (isIgnored(f.path)) continue;
		if (f.size > maxFileSize) {
			oversized.add(f.path);
			continue;
		}
		const b = base[f.path];
		if (b && b.mtime === f.mtime && b.size === f.size) {
			locals.push({ path: f.path, mtime: f.mtime, size: f.size });
		} else {
			const hash = await sha256Hex(await opts.vault.read(f.path));
			locals.push({ path: f.path, mtime: f.mtime, size: f.size, hash });
		}
	}
	const localByPath = new Map(locals.map((l) => [l.path, l]));

	log("Listing remote…");
	const remotes: PlannerRemote[] = [];
	for (const o of await opts.storage.list(objectsRoot)) {
		const path = o.key.slice(objectsRoot.length);
		if (!isSafeVaultPath(path)) {
			log(`Skipping unsafe remote key: ${o.key}`);
			continue;
		}
		if (isIgnored(path)) continue;
		if (o.size > maxFileSize) {
			oversized.add(path);
			continue;
		}
		remotes.push({ path, etag: o.etag, size: o.size });
	}

	const tombstones = new Map<string, PlannerTombstone>();
	for (const o of await opts.storage.list(tombstonesRoot)) {
		const path = o.key.slice(tombstonesRoot.length);
		if (!isSafeVaultPath(path)) continue;
		if (now() - o.lastModified > TOMBSTONE_TTL_MS) {
			await opts.storage.delete(o.key).catch(() => {});
			continue;
		}
		if (!oversized.has(path) && !isIgnored(path)) {
			tombstones.set(path, { deletedAt: o.lastModified });
		}
	}

	// An excluded path (oversized or ignored) must vanish from planning
	// entirely. If it stayed in the base while missing from locals/remotes,
	// the planner would read that as a deletion and delete the other side —
	// data loss for a filter setting.
	for (const path of Object.keys(base)) isIgnored(path);
	result.skipped = [...oversized].sort();
	result.ignored = ignored.size;
	const excluded = new Set([...oversized, ...ignored]);
	let planBase = base;
	if (excluded.size > 0) {
		planBase = {};
		for (const [path, record] of Object.entries(base)) {
			if (!excluded.has(path)) planBase[path] = record;
		}
	}

	const actions = plan(locals, remotes, planBase, tombstones);
	log(`Planned ${actions.length} action(s).`);

	const ctx: SyncContext = {
		opts,
		objectsRoot,
		tombstonesRoot,
		remoteRoot: opts.remoteRoot,
		base,
		localByPath,
		result,
		now,
	};
	try {
		await runPool(actions, opts.concurrency ?? 4, async (action) => {
			try {
				await execute(action, ctx);
			} catch (e) {
				if (e instanceof PreconditionFailedError) {
					result.conflicts.push(action.path);
				} else {
					result.errors.push({ path: action.path, message: String(e) });
				}
			}
		});
	} finally {
		await opts.state.save(base);
	}
	return result;
}

async function execute(action: Action, ctx: SyncContext): Promise<void> {
	const { opts, base, localByPath, result } = ctx;
	const key = ctx.objectsRoot + action.path;
	const tombKey = ctx.tombstonesRoot + action.path;
	switch (action.type) {
		case "upload": {
			const l = localByPath.get(action.path);
			if (!l) return;
			const data = await opts.vault.read(action.path);
			const hash = l.hash ?? (await sha256Hex(data));
			if (action.ifMatch) await versionRemote(ctx, action.path, action.ifMatch);
			const { etag } = await opts.storage.put(key, data, {
				meta: { sha256: hash, mtime: l.mtime },
				...(action.ifMatch ? { ifMatch: action.ifMatch } : { ifNoneMatch: "*" }),
			});
			base[action.path] = { hash, etag, mtime: l.mtime, size: l.size };
			await putShadow(ctx, action.path, data);
			if (action.deleteTombstone) await opts.storage.delete(tombKey).catch(() => {});
			result.uploaded++;
			break;
		}
		case "download": {
			const obj = await opts.storage.get(key);
			if (!obj) {
				delete base[action.path];
				return;
			}
			const stat = await opts.vault.write(action.path, obj.data);
			const hash = obj.meta.sha256 ?? (await sha256Hex(obj.data));
			base[action.path] = { hash, etag: obj.etag, mtime: stat.mtime, size: stat.size };
			await putShadow(ctx, action.path, obj.data);
			result.downloaded++;
			break;
		}
		case "deleteLocal": {
			await opts.vault.remove(action.path);
			delete base[action.path];
			await dropShadow(ctx, action.path);
			result.deletedLocal++;
			break;
		}
		case "deleteRemote": {
			await versionRemote(ctx, action.path, action.ifMatch);
			// Object first, tombstone second: a crash in between degrades to
			// absence-based deletion, which is still correct.
			await opts.storage.delete(key);
			await opts.storage.put(tombKey, new Uint8Array(0), {
				contentType: "application/octet-stream",
			});
			delete base[action.path];
			await dropShadow(ctx, action.path);
			result.deletedRemote++;
			break;
		}
		case "deleteTombstone": {
			await opts.storage.delete(tombKey);
			break;
		}
		case "touchBase": {
			const l = localByPath.get(action.path);
			const b = base[action.path];
			if (l && b) base[action.path] = { ...b, mtime: l.mtime, size: l.size };
			break;
		}
		case "dropBase": {
			delete base[action.path];
			await dropShadow(ctx, action.path);
			break;
		}
		case "conflict": {
			await resolveConflict(action.path, action.reason, ctx);
			break;
		}
	}
}

/**
 * Both sides changed. Resolution ladder:
 * 1. identical content → adopt as base (pseudo-conflict);
 * 2. mergeable text with a valid shadow ancestor → diff3 auto-merge;
 * 3. otherwise local wins the canonical path and the remote version is
 *    preserved as a local "(conflict …)" copy. Nothing is ever discarded.
 */
async function resolveConflict(
	path: string,
	reason: "both-changed" | "both-new",
	ctx: SyncContext
): Promise<void> {
	const { opts, base, localByPath, result } = ctx;
	const key = ctx.objectsRoot + path;

	const l = localByPath.get(path);
	if (!l) return;
	const obj = await opts.storage.get(key);
	if (!obj) {
		// Remote vanished mid-sync; replan next round.
		result.conflicts.push(path);
		return;
	}

	const remoteHash = obj.meta.sha256 ?? (await sha256Hex(obj.data));
	const data = await opts.vault.read(path);
	const localHash = await sha256Hex(data);
	if (remoteHash === localHash) {
		base[path] = { hash: localHash, etag: obj.etag, mtime: l.mtime, size: l.size };
		await putShadow(ctx, path, data);
		return;
	}

	if (reason === "both-changed" && (await tryMerge(path, data, localHash, obj, ctx))) return;

	// Claim the canonical path first (conditional on the version we just read);
	// only then materialize the copy, so a lost race never leaves stray copies.
	await versionRemote(ctx, path, obj.etag);
	const { etag } = await opts.storage.put(key, data, {
		meta: { sha256: localHash, mtime: l.mtime },
		ifMatch: obj.etag,
	});
	base[path] = { hash: localHash, etag, mtime: l.mtime, size: l.size };
	await putShadow(ctx, path, data);

	const copyPath = await uniqueConflictPath(path, ctx.now(), opts.vault);
	await opts.vault.write(copyPath, obj.data);
	result.conflictCopies.push(copyPath);
}

async function tryMerge(
	path: string,
	localData: Uint8Array,
	localHash: string,
	obj: { data: Uint8Array; etag: string },
	ctx: SyncContext
): Promise<boolean> {
	const { opts, base, result } = ctx;
	if (!opts.shadow || !isMergeablePath(path)) return false;
	const b = base[path];
	if (!b) return false;
	if (localData.length > MERGE_MAX_SIZE || obj.data.length > MERGE_MAX_SIZE) return false;

	const shadowData = await opts.shadow.get(path).catch(() => null);
	if (!shadowData || (await sha256Hex(shadowData)) !== b.hash) return false;

	const merged = mergeText(
		textDecoder.decode(shadowData),
		textDecoder.decode(localData),
		textDecoder.decode(obj.data)
	);
	if (merged === null) return false;

	const mergedData = textEncoder.encode(merged);
	const mergedHash = await sha256Hex(mergedData);
	const remoteHash = await sha256Hex(obj.data);

	if (mergedHash === remoteHash) {
		// Remote already contains the merge result; just take it locally.
		const stat = await opts.vault.write(path, mergedData);
		base[path] = { hash: mergedHash, etag: obj.etag, mtime: stat.mtime, size: stat.size };
	} else {
		// Upload first (conditional): a lost race leaves the local file
		// untouched and the conflict is replanned next round.
		await versionRemote(ctx, path, obj.etag);
		const { etag } = await opts.storage.put(ctx.objectsRoot + path, mergedData, {
			meta: { sha256: mergedHash, mtime: ctx.now() },
			ifMatch: obj.etag,
		});
		const stat = await opts.vault.write(path, mergedData);
		base[path] = { hash: mergedHash, etag, mtime: stat.mtime, size: stat.size };
	}
	await putShadow(ctx, path, mergedData);
	result.merged++;
	return true;
}

/**
 * Best-effort: copies the current remote object into versions/ before it is
 * overwritten or deleted, then prunes old versions. Never blocks the sync.
 */
async function versionRemote(ctx: SyncContext, path: string, etag: string): Promise<void> {
	const policy = ctx.opts.versions;
	if (!policy) return;
	try {
		await ctx.opts.storage.copy(
			ctx.objectsRoot + path,
			versionKey(ctx.remoteRoot, path, ctx.now(), etag)
		);
		await pruneVersions(ctx.opts.storage, ctx.remoteRoot, path, policy, ctx.now());
	} catch (e) {
		ctx.opts.log?.(`versioning failed for ${path}: ${String(e)}`);
	}
}

async function putShadow(ctx: SyncContext, path: string, data: Uint8Array): Promise<void> {
	if (!ctx.opts.shadow || !isMergeablePath(path) || data.length > MERGE_MAX_SIZE) return;
	await ctx.opts.shadow.put(path, data).catch(() => {});
}

async function dropShadow(ctx: SyncContext, path: string): Promise<void> {
	await ctx.opts.shadow?.remove(path).catch(() => {});
}

export function conflictCopyPath(path: string, timestamp: number): string {
	const stamp = new Date(timestamp)
		.toISOString()
		.slice(0, 23)
		.replace("T", " ")
		.replace(/:/g, "-")
		.replace(".", "-");
	const slash = path.lastIndexOf("/");
	const dir = slash === -1 ? "" : path.slice(0, slash + 1);
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf(".");
	const stem = dot <= 0 ? name : name.slice(0, dot);
	const ext = dot <= 0 ? "" : name.slice(dot);
	return `${dir}${stem} (conflict ${stamp})${ext}`;
}

async function uniqueConflictPath(
	path: string,
	timestamp: number,
	vault: VaultPort
): Promise<string> {
	const candidate = conflictCopyPath(path, timestamp);
	if (!(await vault.exists(candidate))) return candidate;
	const dot = candidate.lastIndexOf(".");
	const stem = dot <= 0 ? candidate : candidate.slice(0, dot);
	const ext = dot <= 0 ? "" : candidate.slice(dot);
	for (let i = 2; ; i++) {
		const next = `${stem} ${i}${ext}`;
		if (!(await vault.exists(next))) return next;
	}
}

interface RemoteConfig {
	formatVersion: number;
	encryption: string;
	createdAt: string;
}

async function ensureRemoteConfig(storage: StorageAdapter, root: string): Promise<void> {
	const key = `${root}config.json`;
	let existing = await storage.get(key);
	if (!existing) {
		const config: RemoteConfig = {
			formatVersion: FORMAT_VERSION,
			encryption: "none",
			createdAt: new Date().toISOString(),
		};
		try {
			await storage.put(key, textEncoder.encode(JSON.stringify(config, null, 2)), {
				contentType: "application/json",
				ifNoneMatch: "*",
			});
			return;
		} catch (e) {
			if (!(e instanceof PreconditionFailedError)) throw e;
			existing = await storage.get(key);
			if (!existing) throw e;
		}
	}
	let parsed: RemoteConfig;
	try {
		parsed = JSON.parse(textDecoder.decode(existing.data));
	} catch {
		throw new Error(`Remote ${key} is not valid JSON; refusing to sync.`);
	}
	if (parsed.formatVersion !== FORMAT_VERSION) {
		throw new Error(
			`Remote store uses format version ${parsed.formatVersion}, this plugin supports ${FORMAT_VERSION}.`
		);
	}
	if (parsed.encryption !== "none") {
		throw new Error(
			`Remote store uses encryption "${parsed.encryption}", which this version does not support.`
		);
	}
}

export function isSafeVaultPath(path: string): boolean {
	if (!path || path.startsWith("/") || path.includes("\\")) return false;
	return path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

async function runPool<T>(
	items: T[],
	limit: number,
	worker: (item: T) => Promise<void>
): Promise<void> {
	let index = 0;
	const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (index < items.length) {
			const item = items[index++];
			await worker(item);
		}
	});
	await Promise.all(runners);
}
