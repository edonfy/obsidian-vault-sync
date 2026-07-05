import { beforeEach, describe, expect, it } from "vitest";
import { listVersions } from "../../src/engine/versions";
import { VersionPolicy } from "../../src/engine/versions";
import { Clock, MemoryStorage, SimDevice, syncUntilQuiet } from "./memory";

const POLICY: VersionPolicy = { maxPerFile: 3, maxAgeDays: 30 };
const td = new TextDecoder();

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

const versioned = { versions: POLICY };

describe("version history", () => {
	it("keeps the previous content when a file is overwritten", async () => {
		await A.vault.writeText("note.md", "v1");
		await A.sync(versioned);
		await A.vault.writeText("note.md", "v2");
		await A.sync(versioned);

		const versions = await listVersions(storage, "", "note.md");
		expect(versions).toHaveLength(1);
		const obj = await storage.get(versions[0].key);
		expect(td.decode(obj!.data)).toBe("v1");
	});

	it("keeps the last content when a file is deleted", async () => {
		await A.vault.writeText("note.md", "precious");
		await A.sync(versioned);
		await A.vault.remove("note.md");
		await A.sync(versioned);

		expect(storage.objects.has("objects/note.md")).toBe(false);
		const versions = await listVersions(storage, "", "note.md");
		expect(versions).toHaveLength(1);
		const obj = await storage.get(versions[0].key);
		expect(td.decode(obj!.data)).toBe("precious");
	});

	it("prunes beyond maxPerFile, newest kept", async () => {
		await A.vault.writeText("note.md", "v0");
		await A.sync(versioned);
		for (let i = 1; i <= 5; i++) {
			await A.vault.writeText("note.md", `v${i}`);
			await A.sync(versioned);
		}
		const versions = await listVersions(storage, "", "note.md");
		expect(versions).toHaveLength(POLICY.maxPerFile);
		const newest = await storage.get(versions[0].key);
		expect(td.decode(newest!.data)).toBe("v4");
	});

	it("prunes versions older than maxAgeDays", async () => {
		await A.vault.writeText("note.md", "old");
		await A.sync(versioned);
		await A.vault.writeText("note.md", "mid");
		await A.sync(versioned);

		clock.tick(31 * 24 * 60 * 60 * 1000);
		await A.vault.writeText("note.md", "new");
		await A.sync(versioned);

		const versions = await listVersions(storage, "", "note.md");
		expect(versions).toHaveLength(1);
		expect(td.decode((await storage.get(versions[0].key))!.data)).toBe("mid");
	});

	it("conflict resolution versions the losing remote content", async () => {
		await A.vault.writeText("note.md", "base");
		await A.sync(versioned);
		await B.sync(versioned);

		await A.vault.writeText("note.md", "A wins remote");
		await B.vault.writeText("note.md", "B wins canonical");
		await A.sync(versioned);
		await B.sync(versioned);

		const versions = await listVersions(storage, "", "note.md");
		const contents = await Promise.all(
			versions.map(async (v) => td.decode((await storage.get(v.key))!.data))
		);
		expect(contents).toContain("A wins remote");
	});

	it("multi-device convergence is unaffected by versioning", async () => {
		await A.vault.writeText("a.md", "1");
		await B.vault.writeText("b.md", "2");
		const devices = [A, B];
		for (let round = 0; round < 6; round++) {
			let total = 0;
			for (const d of devices) {
				const r = await d.sync(versioned);
				expect(r.errors).toEqual([]);
				total +=
					r.uploaded + r.downloaded + r.deletedLocal + r.deletedRemote + r.merged +
					r.conflictCopies.length + r.conflicts.length;
			}
			if (total === 0) break;
		}
		expect(A.vault.snapshot()).toEqual(B.vault.snapshot());
	});
});
