import { describe, expect, it } from "vitest";
import { Clock, MemoryStorage, SimDevice, syncUntilQuiet } from "./memory";

function mulberry32(seed: number): () => number {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const PATH_POOL = [
	"a.md",
	"b.md",
	"notes/c.md",
	"notes/d.md",
	"notes/deep/e.md",
	"attachments/f.png",
];

describe("multi-device convergence fuzz", () => {
	const SEEDS = Array.from({ length: 25 }, (_, i) => i + 1);

	it.each(SEEDS)("random ops converge (seed %i)", async (seed) => {
		const rng = mulberry32(seed);
		const pick = <T>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];

		const clock = new Clock();
		const storage = new MemoryStorage(clock);
		const devices = [
			new SimDevice("A", storage, clock),
			new SimDevice("B", storage, clock),
			new SimDevice("C", storage, clock),
		];

		let opCounter = 0;
		for (let round = 0; round < 15; round++) {
			const device = pick(devices);
			const opsThisRound = 1 + Math.floor(rng() * 3);
			for (let i = 0; i < opsThisRound; i++) {
				const path = pick(PATH_POOL);
				const roll = rng();
				if (roll < 0.55) {
					await device.vault.writeText(path, `content-${seed}-${opCounter++}`);
				} else if (roll < 0.8) {
					if (await device.vault.exists(path)) await device.vault.remove(path);
					else await device.vault.writeText(path, `created-${seed}-${opCounter++}`);
				} else {
					if (await device.vault.exists(path)) await device.vault.remove(path);
				}
				clock.tick(50 + Math.floor(rng() * 2000));
			}
			if (rng() < 0.7) {
				const r = await device.sync();
				expect(r.errors).toEqual([]);
			}
		}

		const rounds = await syncUntilQuiet(devices, 12);
		expect(rounds).toBeLessThanOrEqual(12);

		const snapshots = devices.map((d) => d.vault.snapshot());
		expect(snapshots[1]).toEqual(snapshots[0]);
		expect(snapshots[2]).toEqual(snapshots[0]);

		// Remote objects must mirror the converged vault exactly.
		const remotePaths = [...storage.objects.keys()]
			.filter((k) => k.startsWith("objects/"))
			.map((k) => k.slice("objects/".length))
			.sort();
		expect(remotePaths).toEqual(Object.keys(snapshots[0]).sort());
	});
});
