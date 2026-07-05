import { App, TFile, TFolder, normalizePath } from "obsidian";
import { LocalFile, VaultPort } from "../engine/types";

export class ObsidianVaultPort implements VaultPort {
	constructor(private readonly app: App) {}

	async listFiles(): Promise<LocalFile[]> {
		return this.app.vault.getFiles().map((f) => ({
			path: f.path,
			mtime: f.stat.mtime,
			size: f.stat.size,
		}));
	}

	async read(path: string): Promise<Uint8Array> {
		const file = this.getFile(path);
		return new Uint8Array(await this.app.vault.readBinary(file));
	}

	async write(path: string, data: Uint8Array): Promise<LocalFile> {
		const normalized = normalizePath(path);
		await this.ensureParentFolders(normalized);
		const buffer = toArrayBuffer(data);
		const existing = this.app.vault.getAbstractFileByPath(normalized);
		if (existing instanceof TFile) {
			await this.app.vault.modifyBinary(existing, buffer);
		} else if (existing) {
			throw new Error(`Cannot write "${normalized}": a folder exists at this path.`);
		} else {
			await this.app.vault.createBinary(normalized, buffer);
		}
		const written = this.getFile(normalized);
		return { path: written.path, mtime: written.stat.mtime, size: written.stat.size };
	}

	async exists(path: string): Promise<boolean> {
		return this.app.vault.getAbstractFileByPath(normalizePath(path)) !== null;
	}

	async remove(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (file) await this.app.fileManager.trashFile(file);
	}

	private getFile(path: string): TFile {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!(file instanceof TFile)) throw new Error(`File not found in vault: ${path}`);
		return file;
	}

	private async ensureParentFolders(path: string): Promise<void> {
		const parts = path.split("/").slice(0, -1);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			const existing = this.app.vault.getAbstractFileByPath(current);
			if (existing instanceof TFolder) continue;
			if (existing) throw new Error(`Cannot create folder "${current}": a file is in the way.`);
			await this.app.vault.createFolder(current).catch(() => {});
		}
	}
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
	if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
		return data.buffer as ArrayBuffer;
	}
	return data.slice().buffer as ArrayBuffer;
}
