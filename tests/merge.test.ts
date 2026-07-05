import { describe, expect, it } from "vitest";
import { isMergeablePath, mergeText } from "../src/engine/merge";

const BASE = ["# Title", "", "line a", "line b", "line c", "", "line x", "line y", "line z"].join("\n");

describe("mergeText", () => {
	it("merges non-overlapping edits from both sides", () => {
		const local = BASE.replace("line a", "line a EDITED-LOCAL");
		const remote = BASE.replace("line z", "line z EDITED-REMOTE");
		const merged = mergeText(BASE, local, remote);
		expect(merged).toContain("line a EDITED-LOCAL");
		expect(merged).toContain("line z EDITED-REMOTE");
	});

	it("returns null on overlapping edits", () => {
		const local = BASE.replace("line b", "local version");
		const remote = BASE.replace("line b", "remote version");
		expect(mergeText(BASE, local, remote)).toBeNull();
	});

	it("treats identical changes on both sides as non-conflicting", () => {
		const both = BASE.replace("line b", "same change");
		const merged = mergeText(BASE, both, both);
		expect(merged).toBe(both);
	});

	it("merges an insertion against a distant deletion", () => {
		const local = BASE.replace("line a\n", "line a\ninserted after a\n");
		const remote = BASE.replace("line y\n", "");
		const merged = mergeText(BASE, local, remote);
		expect(merged).toContain("inserted after a");
		expect(merged).not.toContain("line y");
	});
});

describe("isMergeablePath", () => {
	it("accepts markdown and text files", () => {
		expect(isMergeablePath("notes/daily.md")).toBe(true);
		expect(isMergeablePath("todo.TXT")).toBe(true);
	});
	it("rejects binaries, extensionless and dotfiles", () => {
		expect(isMergeablePath("img/photo.png")).toBe(false);
		expect(isMergeablePath("Makefile")).toBe(false);
		expect(isMergeablePath(".md")).toBe(false);
		expect(isMergeablePath("dir.md/file.png")).toBe(false);
	});
});
