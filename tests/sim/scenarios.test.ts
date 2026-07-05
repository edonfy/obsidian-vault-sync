import { beforeEach, describe, expect, it } from "vitest";
import { TOMBSTONE_TTL_MS } from "../../src/engine/sync";
import { Clock, MemoryStorage, SimDevice, syncUntilQuiet } from "./memory";

let clock: Clock;
let storage: MemoryStorage;
let A: SimDevice;
let B: SimDevice;

beforeEach(() => {
	clock = new Clock();
	storage = new MemoryStorage(clock);
	A = new SimDevice("A", storage, clock);
	B = new SimDevice("B", storage, clock);
});

describe("propagation", () => {
	it("create on A appears on B", async () => {
		await A.vault.writeText("note.md", "hello");
		await A.sync();
		await B.sync();
		expect(B.vault.text("note.md")).toBe("hello");
	});

	it("edit on B propagates back to A", async () => {
		await A.vault.writeText("note.md", "v1");
		await syncUntilQuiet([A, B]);
		await B.vault.writeText("note.md", "v2");
		await syncUntilQuiet([B, A]);
		expect(A.vault.text("note.md")).toBe("v2");
		expect(A.vault.snapshot()).toEqual(B.vault.snapshot());
	});

	it("delete on A removes on B via tombstone", async () => {
		await A.vault.writeText("note.md", "v1");
		await syncUntilQuiet([A, B]);
		await A.vault.remove("note.md");
		await A.sync();
		expect(storage.objects.has("objects/note.md")).toBe(false);
		expect(storage.objects.has("tombstones/note.md")).toBe(true);
		await B.sync();
		expect(B.vault.text("note.md")).toBeUndefined();
	});
});

describe("edit wins over delete", () => {
	it("offline edit resurrects a deleted file and clears the tombstone", async () => {
		await A.vault.writeText("note.md", "v1");
		await syncUntilQuiet([A, B]);

		await A.vault.remove("note.md");
		await A.sync();
		await B.vault.writeText("note.md", "v2 edited offline");
		await syncUntilQuiet([B, A]);

		expect(A.vault.text("note.md")).toBe("v2 edited offline");
		expect(B.vault.text("note.md")).toBe("v2 edited offline");
		expect(storage.objects.has("tombstones/note.md")).toBe(false);
	});

	it("remote edit survives when the deleting device syncs last", async () => {
		await A.vault.writeText("note.md", "v1");
		await syncUntilQuiet([A, B]);

		await B.vault.writeText("note.md", "v2");
		await B.sync();
		await A.vault.remove("note.md");
		await syncUntilQuiet([A, B]);

		expect(A.vault.text("note.md")).toBe("v2");
	});
});

describe("conflicts keep both sides", () => {
	it("both-changed produces one canonical version plus a conflict copy everywhere", async () => {
		await A.vault.writeText("note.md", "base");
		await syncUntilQuiet([A, B]);

		await A.vault.writeText("note.md", "A version");
		await B.vault.writeText("note.md", "B version");
		await A.sync();
		await syncUntilQuiet([B, A]);

		const snapA = A.vault.snapshot();
		expect(snapA).toEqual(B.vault.snapshot());
		const contents = Object.values(snapA).sort();
		expect(contents).toEqual(["A version", "B version"]);
		const copyName = Object.keys(snapA).find((p) => p.includes("(conflict"));
		expect(copyName).toBeDefined();
		expect(snapA[copyName!]).toBe("A version");
	});

	it("identical independent edits converge without a copy", async () => {
		await A.vault.writeText("note.md", "base");
		await syncUntilQuiet([A, B]);

		await A.vault.writeText("note.md", "same result");
		await B.vault.writeText("note.md", "same result");
		await A.sync();
		await syncUntilQuiet([B, A]);

		expect(Object.keys(A.vault.snapshot())).toEqual(["note.md"]);
		expect(A.vault.snapshot()).toEqual(B.vault.snapshot());
	});

	it("both-new same path with different content keeps both", async () => {
		await A.vault.writeText("idea.md", "from A");
		await B.vault.writeText("idea.md", "from B");
		await A.sync();
		await syncUntilQuiet([B, A]);

		const contents = Object.values(A.vault.snapshot()).sort();
		expect(contents).toEqual(["from A", "from B"]);
		expect(A.vault.snapshot()).toEqual(B.vault.snapshot());
	});
});

describe("fresh device without base state", () => {
	it("stale local copy predating a deletion is deleted, not resurrected", async () => {
		await A.vault.writeText("note.md", "v1");
		await A.sync();

		const C = new SimDevice("C", storage, clock);
		await C.vault.writeText("note.md", "v1");

		clock.tick(5000);
		await A.vault.remove("note.md");
		await A.sync();

		await C.sync();
		expect(C.vault.text("note.md")).toBeUndefined();
	});

	it("local file newer than the tombstone wins and clears it", async () => {
		await A.vault.writeText("note.md", "v1");
		await A.sync();
		await A.vault.remove("note.md");
		await A.sync();

		clock.tick(5000);
		const C = new SimDevice("C", storage, clock);
		await C.vault.writeText("note.md", "recreated later");
		await syncUntilQuiet([C, A]);

		expect(A.vault.text("note.md")).toBe("recreated later");
		expect(storage.objects.has("tombstones/note.md")).toBe(false);
	});
});

describe("tombstone lifecycle", () => {
	it("tombstones older than the TTL are pruned", async () => {
		await A.vault.writeText("note.md", "v1");
		await syncUntilQuiet([A, B]);
		await A.vault.remove("note.md");
		await A.sync();
		expect(storage.objects.has("tombstones/note.md")).toBe(true);

		clock.tick(TOMBSTONE_TTL_MS + 1000);
		await B.sync();
		expect(storage.objects.has("tombstones/note.md")).toBe(false);
	});

	it("a crash between upload and tombstone cleanup self-heals", async () => {
		await A.vault.writeText("note.md", "v1");
		await syncUntilQuiet([A, B]);
		// Simulate the inconsistent state: object and tombstone both present.
		await storage.put("tombstones/note.md", new Uint8Array(0));
		await syncUntilQuiet([A, B]);
		expect(storage.objects.has("tombstones/note.md")).toBe(false);
		expect(A.vault.text("note.md")).toBe("v1");
	});
});

describe("state loss", () => {
	it("device with lost base state reconciles by content without data loss", async () => {
		await A.vault.writeText("a.md", "alpha");
		await A.vault.writeText("b.md", "beta");
		await syncUntilQuiet([A, B]);

		const B2 = new SimDevice("B2", storage, clock);
		B2.vault.files.set("a.md", B.vault.files.get("a.md")!);
		B2.vault.files.set("b.md", B.vault.files.get("b.md")!);
		await syncUntilQuiet([B2, A]);

		expect(B2.vault.snapshot()).toEqual(A.vault.snapshot());
		expect(Object.keys(A.vault.snapshot()).sort()).toEqual(["a.md", "b.md"]);
	});
});
