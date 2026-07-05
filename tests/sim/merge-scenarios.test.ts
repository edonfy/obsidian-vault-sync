import { beforeEach, describe, expect, it } from "vitest";
import { Clock, MemoryStorage, SimDevice, syncUntilQuiet } from "./memory";

const DOC = ["# Notes", "", "alpha", "beta", "gamma", "", "one", "two", "three"].join("\n");

let clock: Clock;
let storage: MemoryStorage;
let A: SimDevice;
let B: SimDevice;

beforeEach(async () => {
	clock = new Clock();
	storage = new MemoryStorage(clock);
	A = new SimDevice("A", storage, clock);
	B = new SimDevice("B", storage, clock);
	await A.vault.writeText("doc.md", DOC);
	await syncUntilQuiet([A, B]);
});

describe("diff3 auto-merge", () => {
	it("merges non-overlapping concurrent edits with no conflict copy", async () => {
		await A.vault.writeText("doc.md", DOC.replace("alpha", "alpha (A)"));
		await B.vault.writeText("doc.md", DOC.replace("three", "three (B)"));
		await A.sync();
		const rB = await B.sync();
		expect(rB.merged).toBe(1);
		expect(rB.conflictCopies).toEqual([]);
		await syncUntilQuiet([A, B]);

		const snap = A.vault.snapshot();
		expect(snap).toEqual(B.vault.snapshot());
		expect(Object.keys(snap)).toEqual(["doc.md"]);
		expect(snap["doc.md"]).toContain("alpha (A)");
		expect(snap["doc.md"]).toContain("three (B)");
	});

	it("falls back to a conflict copy on overlapping edits", async () => {
		await A.vault.writeText("doc.md", DOC.replace("beta", "beta by A"));
		await B.vault.writeText("doc.md", DOC.replace("beta", "beta by B"));
		await A.sync();
		const rB = await B.sync();
		expect(rB.merged).toBe(0);
		expect(rB.conflictCopies).toHaveLength(1);
		await syncUntilQuiet([A, B]);

		const contents = Object.values(A.vault.snapshot());
		expect(contents.some((c) => c.includes("beta by A"))).toBe(true);
		expect(contents.some((c) => c.includes("beta by B"))).toBe(true);
	});

	it("falls back to a conflict copy when the shadow ancestor is missing", async () => {
		B.shadow.files.clear();
		await A.vault.writeText("doc.md", DOC.replace("alpha", "alpha (A)"));
		await B.vault.writeText("doc.md", DOC.replace("three", "three (B)"));
		await A.sync();
		const rB = await B.sync();
		expect(rB.merged).toBe(0);
		expect(rB.conflictCopies).toHaveLength(1);
		await syncUntilQuiet([A, B]);
		expect(A.vault.snapshot()).toEqual(B.vault.snapshot());
	});

	it("does not merge non-markdown files", async () => {
		await A.vault.writeText("data.bin", "v0");
		await syncUntilQuiet([A, B]);
		await A.vault.writeText("data.bin", "v1-A");
		await B.vault.writeText("data.bin", "v1-B");
		await A.sync();
		const rB = await B.sync();
		expect(rB.merged).toBe(0);
		expect(rB.conflictCopies).toHaveLength(1);
	});

	it("merged three-device edits converge", async () => {
		const C = new SimDevice("C", storage, clock);
		await syncUntilQuiet([A, B, C]);

		await A.vault.writeText("doc.md", DOC.replace("alpha", "alpha (A)"));
		await B.vault.writeText("doc.md", DOC.replace("gamma", "gamma (B)"));
		await C.vault.writeText("doc.md", DOC.replace("three", "three (C)"));
		await syncUntilQuiet([A, B, C], 12);

		const snap = A.vault.snapshot();
		expect(snap).toEqual(B.vault.snapshot());
		expect(snap).toEqual(C.vault.snapshot());
		const doc = snap["doc.md"];
		expect(doc).toContain("alpha (A)");
		expect(doc).toContain("gamma (B)");
		expect(doc).toContain("three (C)");
	});
});

describe("max file size cap", () => {
	it("oversized files are skipped entirely without deleting anything", async () => {
		await A.vault.writeText("big.md", "x".repeat(500));
		await syncUntilQuiet([A, B]);
		expect(B.vault.text("big.md")).toBeDefined();

		// Re-sync with a cap below the file size: the file must be reported
		// as skipped and must survive on both sides and on the remote.
		const rA = await A.sync({ maxFileSize: 100 });
		expect(rA.skipped).toEqual(["big.md"]);
		expect(rA.deletedLocal + rA.deletedRemote).toBe(0);
		expect(storage.objects.has("objects/big.md")).toBe(true);
		expect(A.vault.text("big.md")).toBeDefined();

		const rB = await B.sync({ maxFileSize: 100 });
		expect(rB.skipped).toEqual(["big.md"]);
		expect(B.vault.text("big.md")).toBeDefined();
	});
});
