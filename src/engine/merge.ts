import { diff3Merge } from "node-diff3";

/** Files above this size are never auto-merged (memory bound, mobile-safe). */
export const MERGE_MAX_SIZE = 1024 * 1024;

const MERGEABLE_EXTENSIONS = new Set(["md", "txt"]);

export function isMergeablePath(path: string): boolean {
	const slash = path.lastIndexOf("/");
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return false;
	return MERGEABLE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * Three-way line merge. Returns the merged text when every region merges
 * cleanly, or null when any region truly conflicts (caller falls back to a
 * conflict copy). Identical changes on both sides are not conflicts.
 */
export function mergeText(base: string, local: string, remote: string): string | null {
	const regions = diff3Merge(local.split("\n"), base.split("\n"), remote.split("\n"), {
		excludeFalseConflicts: true,
	});
	const out: string[] = [];
	for (const region of regions) {
		if (region.ok) out.push(...region.ok);
		else return null;
	}
	return out.join("\n");
}
