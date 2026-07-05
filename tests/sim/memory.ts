import {
	GetResult,
	HeadResult,
	ObjectInfo,
	PreconditionFailedError,
	PutOptions,
	RemoteMeta,
	StorageAdapter,
} from "../../src/storage/types";
import { sha256Hex } from "../../src/storage/sigv4";
import { BaseState, LocalFile, ShadowPort, StatePort, VaultPort } from "../../src/engine/types";
import { runSync, SyncOptions, SyncResult } from "../../src/engine/sync";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Shared logical clock: every write anywhere advances time by 1ms. */
export class Clock {
	private t = 1_700_000_000_000;
	now = (): number => this.t;
	tick(ms = 1): number {
		this.t += ms;
		return this.t;
	}
}

interface StoredObject {
	data: Uint8Array;
	etag: string;
	meta: RemoteMeta;
	lastModified: number;
}

export class MemoryStorage implements StorageAdapter {
	readonly objects = new Map<string, StoredObject>();

	constructor(private readonly clock: Clock) {}

	async list(prefix: string, maxKeys?: number): Promise<ObjectInfo[]> {
		const out: ObjectInfo[] = [];
		for (const key of [...this.objects.keys()].sort()) {
			if (!key.startsWith(prefix)) continue;
			const o = this.objects.get(key)!;
			out.push({ key, size: o.data.length, etag: o.etag, lastModified: o.lastModified });
			if (maxKeys !== undefined && out.length >= maxKeys) break;
		}
		return out;
	}

	async head(key: string): Promise<HeadResult | null> {
		const o = this.objects.get(key);
		return o ? { etag: o.etag, size: o.data.length, meta: { ...o.meta } } : null;
	}

	async get(key: string): Promise<GetResult | null> {
		const o = this.objects.get(key);
		return o ? { data: o.data.slice(), etag: o.etag, meta: { ...o.meta } } : null;
	}

	async put(key: string, data: Uint8Array, opts?: PutOptions): Promise<{ etag: string }> {
		const existing = this.objects.get(key);
		if (opts?.ifNoneMatch === "*" && existing) throw new PreconditionFailedError(key);
		if (opts?.ifMatch && (!existing || existing.etag !== opts.ifMatch)) {
			throw new PreconditionFailedError(key);
		}
		const etag = (await sha256Hex(data)).slice(0, 16);
		this.objects.set(key, {
			data: data.slice(),
			etag,
			meta: { ...opts?.meta },
			lastModified: this.clock.tick(),
		});
		return { etag };
	}

	async delete(key: string): Promise<void> {
		this.objects.delete(key);
	}

	async copy(srcKey: string, dstKey: string): Promise<void> {
		const src = this.objects.get(srcKey);
		if (!src) throw new Error(`copy source missing: ${srcKey}`);
		this.objects.set(dstKey, {
			data: src.data.slice(),
			etag: src.etag,
			meta: { ...src.meta },
			lastModified: this.clock.tick(),
		});
	}
}

export class MemoryVault implements VaultPort {
	readonly files = new Map<string, { data: Uint8Array; mtime: number }>();

	constructor(private readonly clock: Clock) {}

	async listFiles(): Promise<LocalFile[]> {
		return [...this.files.entries()].map(([path, f]) => ({
			path,
			mtime: f.mtime,
			size: f.data.length,
		}));
	}

	async read(path: string): Promise<Uint8Array> {
		const f = this.files.get(path);
		if (!f) throw new Error(`File not found in vault: ${path}`);
		return f.data.slice();
	}

	async write(path: string, data: Uint8Array): Promise<LocalFile> {
		const mtime = this.clock.tick();
		this.files.set(path, { data: data.slice(), mtime });
		return { path, mtime, size: data.length };
	}

	async remove(path: string): Promise<void> {
		this.files.delete(path);
	}

	async exists(path: string): Promise<boolean> {
		return this.files.has(path);
	}

	writeText(path: string, text: string): Promise<LocalFile> {
		return this.write(path, textEncoder.encode(text));
	}

	text(path: string): string | undefined {
		const f = this.files.get(path);
		return f ? textDecoder.decode(f.data) : undefined;
	}

	/** path → text content, for cross-device equality assertions. */
	snapshot(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const [path, f] of this.files) out[path] = textDecoder.decode(f.data);
		return out;
	}
}

export class MemoryShadow implements ShadowPort {
	readonly files = new Map<string, Uint8Array>();

	async get(path: string): Promise<Uint8Array | null> {
		const data = this.files.get(path);
		return data ? data.slice() : null;
	}

	async put(path: string, data: Uint8Array): Promise<void> {
		this.files.set(path, data.slice());
	}

	async remove(path: string): Promise<void> {
		this.files.delete(path);
	}
}

export class MemoryState implements StatePort {
	private base: BaseState = {};

	async load(): Promise<BaseState> {
		return structuredClone(this.base);
	}

	async save(state: BaseState): Promise<void> {
		this.base = structuredClone(state);
	}
}

export class SimDevice {
	readonly vault: MemoryVault;
	readonly state = new MemoryState();
	readonly shadow = new MemoryShadow();

	constructor(
		readonly name: string,
		private readonly storage: MemoryStorage,
		private readonly clock: Clock
	) {
		this.vault = new MemoryVault(clock);
	}

	sync(extra: Partial<SyncOptions> = {}): Promise<SyncResult> {
		return runSync({
			vault: this.vault,
			storage: this.storage,
			state: this.state,
			shadow: this.shadow,
			remoteRoot: "",
			now: this.clock.now,
			...extra,
		});
	}
}

export function activity(r: SyncResult): number {
	return (
		r.uploaded +
		r.downloaded +
		r.deletedLocal +
		r.deletedRemote +
		r.merged +
		r.conflictCopies.length +
		r.conflicts.length
	);
}

/**
 * Round-robin syncs until a full round produces zero activity.
 * Throws if the system does not quiesce — the convergence assertion.
 */
export async function syncUntilQuiet(devices: SimDevice[], maxRounds = 10): Promise<number> {
	for (let round = 1; round <= maxRounds; round++) {
		let total = 0;
		for (const d of devices) {
			const r = await d.sync();
			if (r.errors.length) {
				throw new Error(`Sync errors on ${d.name}: ${JSON.stringify(r.errors)}`);
			}
			total += activity(r);
		}
		if (total === 0) return round;
	}
	throw new Error(`Did not converge within ${maxRounds} rounds`);
}
