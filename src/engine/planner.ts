import { BaseState } from "./types";

export interface PlannerLocal {
	path: string;
	mtime: number;
	size: number;
	/**
	 * SHA-256 of local content. Undefined only when a base record exists and
	 * mtime+size match it (fast path: assumed unchanged).
	 */
	hash?: string;
}

export interface PlannerRemote {
	path: string;
	etag: string;
	size: number;
}

export interface PlannerTombstone {
	/** When the deletion was recorded remotely (tombstone object LastModified). */
	deletedAt: number;
}

export type Action =
	| { type: "upload"; path: string; ifMatch?: string; deleteTombstone?: boolean }
	| { type: "download"; path: string }
	| { type: "deleteLocal"; path: string }
	| { type: "deleteRemote"; path: string; ifMatch: string }
	| { type: "deleteTombstone"; path: string }
	| { type: "dropBase"; path: string }
	| { type: "touchBase"; path: string }
	| { type: "conflict"; path: string; reason: "both-changed" | "both-new" };

type Change = "same" | "changed" | "deleted";

/**
 * Three-way comparison of local files, remote objects and the base snapshot
 * from the last successful sync, plus remote deletion tombstones.
 * Pure function — all IO happens outside.
 */
export function plan(
	locals: PlannerLocal[],
	remotes: PlannerRemote[],
	base: BaseState,
	tombstones: Map<string, PlannerTombstone> = new Map()
): Action[] {
	const localByPath = new Map(locals.map((l) => [l.path, l]));
	const remoteByPath = new Map(remotes.map((r) => [r.path, r]));
	const paths = new Set<string>([
		...localByPath.keys(),
		...remoteByPath.keys(),
		...Object.keys(base),
		...tombstones.keys(),
	]);

	const actions: Action[] = [];
	for (const path of paths) {
		const l = localByPath.get(path);
		const r = remoteByPath.get(path);
		const b = base[path];
		const t = tombstones.get(path);

		// A live object supersedes its tombstone (resurrection completed,
		// or a crash between upload and tombstone cleanup).
		if (r && t) actions.push({ type: "deleteTombstone", path });
		const tomb = !r ? t : undefined;

		if (!b) {
			if (l && r) {
				actions.push({ type: "conflict", path, reason: "both-new" });
			} else if (l && tomb) {
				// No base to prove this is the deleted file. Heuristic: a local
				// file older than the deletion predates it — apply the delete;
				// a newer one is a re-creation — it wins.
				if (l.mtime > tomb.deletedAt) {
					actions.push({ type: "upload", path, deleteTombstone: true });
				} else {
					actions.push({ type: "deleteLocal", path });
				}
			} else if (l) {
				actions.push({ type: "upload", path });
			} else if (r) {
				actions.push({ type: "download", path });
			}
			continue;
		}

		const localChange: Change = !l
			? "deleted"
			: l.hash === undefined || l.hash === b.hash
				? "same"
				: "changed";
		const remoteChange: Change = !r ? "deleted" : r.etag === b.etag ? "same" : "changed";

		if (localChange === "same" && remoteChange === "same") {
			if (l && (l.mtime !== b.mtime || l.size !== b.size)) {
				actions.push({ type: "touchBase", path });
			}
		} else if (localChange === "changed" && remoteChange === "same") {
			actions.push({ type: "upload", path, ifMatch: b.etag });
		} else if (localChange === "same" && remoteChange === "changed") {
			actions.push({ type: "download", path });
		} else if (localChange === "changed" && remoteChange === "changed") {
			actions.push({ type: "conflict", path, reason: "both-changed" });
		} else if (localChange === "deleted" && remoteChange === "same") {
			actions.push({ type: "deleteRemote", path, ifMatch: b.etag });
		} else if (localChange === "same" && remoteChange === "deleted") {
			actions.push({ type: "deleteLocal", path });
		} else if (localChange === "deleted" && remoteChange === "changed") {
			// Edit wins over delete: restore the remote version locally.
			actions.push({ type: "download", path });
		} else if (localChange === "changed" && remoteChange === "deleted") {
			actions.push({ type: "upload", path, deleteTombstone: !!tomb });
		} else {
			// deleted on both sides
			actions.push({ type: "dropBase", path });
		}
	}
	return actions;
}
