import { describe, expect, it } from "vitest";
import { Action, plan, PlannerLocal, PlannerRemote } from "../src/engine/planner";
import { BaseState } from "../src/engine/types";

const P = "note.md";
const base: BaseState = { [P]: { hash: "h1", etag: "e1", mtime: 100, size: 10 } };

function local(over: Partial<PlannerLocal> = {}): PlannerLocal[] {
	return [{ path: P, mtime: 100, size: 10, ...over }];
}
function remote(over: Partial<PlannerRemote> = {}): PlannerRemote[] {
	return [{ path: P, etag: "e1", size: 10, ...over }];
}
function only(actions: Action[]): Action {
	expect(actions).toHaveLength(1);
	return actions[0];
}

describe("plan — with base record", () => {
	it("unchanged/unchanged → no action", () => {
		expect(plan(local(), remote(), base)).toHaveLength(0);
	});

	it("touched but same hash → touchBase", () => {
		const a = only(plan(local({ mtime: 200, hash: "h1" }), remote(), base));
		expect(a).toEqual({ type: "touchBase", path: P });
	});

	it("changed/unchanged → upload with ifMatch", () => {
		const a = only(plan(local({ mtime: 200, hash: "h2" }), remote(), base));
		expect(a).toEqual({ type: "upload", path: P, ifMatch: "e1" });
	});

	it("unchanged/changed → download", () => {
		const a = only(plan(local(), remote({ etag: "e2" }), base));
		expect(a).toEqual({ type: "download", path: P });
	});

	it("changed/changed → conflict", () => {
		const a = only(plan(local({ mtime: 200, hash: "h2" }), remote({ etag: "e2" }), base));
		expect(a).toEqual({ type: "conflict", path: P, reason: "both-changed" });
	});

	it("deleted locally/unchanged → deleteRemote", () => {
		const a = only(plan([], remote(), base));
		expect(a).toEqual({ type: "deleteRemote", path: P, ifMatch: "e1" });
	});

	it("unchanged/deleted remotely → deleteLocal", () => {
		const a = only(plan(local(), [], base));
		expect(a).toEqual({ type: "deleteLocal", path: P });
	});

	it("deleted locally/changed remotely → download (edit wins over delete)", () => {
		const a = only(plan([], remote({ etag: "e2" }), base));
		expect(a).toEqual({ type: "download", path: P });
	});

	it("changed locally/deleted remotely → upload (edit wins over delete)", () => {
		const a = only(plan(local({ mtime: 200, hash: "h2" }), [], base));
		expect(a).toEqual({ type: "upload", path: P, deleteTombstone: false });
	});

	it("deleted on both sides → dropBase", () => {
		const a = only(plan([], [], base));
		expect(a).toEqual({ type: "dropBase", path: P });
	});
});

describe("plan — without base record", () => {
	it("new local only → upload without ifMatch", () => {
		const a = only(plan(local({ hash: "h1" }), [], {}));
		expect(a).toEqual({ type: "upload", path: P });
	});

	it("new remote only → download", () => {
		const a = only(plan([], remote(), {}));
		expect(a).toEqual({ type: "download", path: P });
	});

	it("new on both sides → conflict (orchestrator resolves equal content)", () => {
		const a = only(plan(local({ hash: "h1" }), remote(), {}));
		expect(a).toEqual({ type: "conflict", path: P, reason: "both-new" });
	});
});

describe("plan — tombstones", () => {
	const tomb = (deletedAt: number) => new Map([[P, { deletedAt }]]);

	it("live object supersedes its tombstone", () => {
		const actions = plan(local(), remote(), base, tomb(50));
		expect(actions).toEqual([{ type: "deleteTombstone", path: P }]);
	});

	it("no base: local older than tombstone → deleteLocal", () => {
		const a = only(plan(local({ mtime: 40, hash: "h1" }), [], {}, tomb(50)));
		expect(a).toEqual({ type: "deleteLocal", path: P });
	});

	it("no base: local newer than tombstone → upload and clear tombstone", () => {
		const a = only(plan(local({ mtime: 60, hash: "h1" }), [], {}, tomb(50)));
		expect(a).toEqual({ type: "upload", path: P, deleteTombstone: true });
	});

	it("base + local changed + tombstone → resurrect upload clears tombstone", () => {
		const a = only(plan(local({ mtime: 200, hash: "h2" }), [], base, tomb(150)));
		expect(a).toEqual({ type: "upload", path: P, deleteTombstone: true });
	});

	it("base + local unchanged + tombstone → deleteLocal", () => {
		const a = only(plan(local(), [], base, tomb(150)));
		expect(a).toEqual({ type: "deleteLocal", path: P });
	});

	it("tombstone alone (no local, no base) → no action", () => {
		expect(plan([], [], {}, tomb(50))).toHaveLength(0);
	});
});

describe("plan — multiple paths", () => {
	it("handles disjoint path sets", () => {
		const actions = plan(
			[{ path: "a.md", mtime: 1, size: 1, hash: "ha" }],
			[{ path: "b.md", etag: "eb", size: 2 }],
			{ "c.md": { hash: "hc", etag: "ec", mtime: 3, size: 3 } }
		);
		expect(actions).toHaveLength(3);
		expect(actions).toContainEqual({ type: "upload", path: "a.md" });
		expect(actions).toContainEqual({ type: "download", path: "b.md" });
		expect(actions).toContainEqual({ type: "dropBase", path: "c.md" });
	});
});
