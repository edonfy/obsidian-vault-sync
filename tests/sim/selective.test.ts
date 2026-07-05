import { beforeEach, describe, expect, it } from "vitest";
import { buildIgnoreFilter } from "../../src/engine/ignore";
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

describe("buildIgnoreFilter", () => {
	it("matches folders as whole segments", () => {
		const f = buildIgnoreFilter("private\nwork/drafts", "")!;
		expect(f("private/secret.md")).toBe(true);
		expect(f("private")).toBe(true);
		expect(f("privateer/x.md")).toBe(false);
		expect(f("work/drafts/a.md")).toBe(true);
		expect(f("work/other.md")).toBe(false);
	});

	it("matches extensions case-insensitively, dot optional", () => {
		const f = buildIgnoreFilter("", ".mp4, PDF")!;
		expect(f("video/clip.MP4")).toBe(true);
		expect(f("docs/paper.pdf")).toBe(true);
		expect(f("docs/paper.md")).toBe(false);
	});

	it("returns undefined when there are no rules", () => {
		expect(buildIgnoreFilter("  ", " \n")).toBeUndefined();
	});
});

describe("selective sync", () => {
	const opts = { ignore: buildIgnoreFilter("private", "mp4") };

	it("excluded paths are not uploaded", async () => {
		await A.vault.writeText("notes/a.md", "sync me");
		await A.vault.writeText("private/diary.md", "keep local");
		await A.vault.writeText("clip.mp4", "binary");
		const r = await A.sync(opts);
		expect(r.ignored).toBe(2);
		await B.sync(opts);

		expect(B.vault.text("notes/a.md")).toBe("sync me");
		expect(B.vault.text("private/diary.md")).toBeUndefined();
		expect(storage.objects.has("objects/private/diary.md")).toBe(false);
		expect(storage.objects.has("objects/clip.mp4")).toBe(false);
	});

	it("excluding an already-synced folder deletes nothing anywhere", async () => {
		await A.vault.writeText("private/diary.md", "v1");
		await syncUntilQuiet([A, B]);
		expect(B.vault.text("private/diary.md")).toBe("v1");

		const rA = await A.sync(opts);
		const rB = await B.sync(opts);
		expect(rA.deletedLocal + rA.deletedRemote + rB.deletedLocal + rB.deletedRemote).toBe(0);
		expect(A.vault.text("private/diary.md")).toBe("v1");
		expect(B.vault.text("private/diary.md")).toBe("v1");
		expect(storage.objects.has("objects/private/diary.md")).toBe(true);
	});

	it("excluded remote objects are not downloaded", async () => {
		await A.vault.writeText("private/diary.md", "remote only");
		await A.sync();
		const r = await B.sync(opts);
		expect(r.downloaded).toBe(0);
		expect(B.vault.text("private/diary.md")).toBeUndefined();
	});
});
