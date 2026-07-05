import { Plugin } from "obsidian";
import { ShadowPort } from "../engine/types";

/**
 * Shadow copies live under the plugin folder, mirroring vault paths:
 * .obsidian/plugins/vault-sync/shadow/<vault-path>
 * The whole tree is a disposable cache — deleting it only disables
 * auto-merge until files sync again.
 */
export class PluginShadowStore implements ShadowPort {
	constructor(private readonly plugin: Plugin) {}

	private get root(): string {
		return `${this.plugin.manifest.dir}/shadow`;
	}

	private fullPath(path: string): string {
		return `${this.root}/${path}`;
	}

	async get(path: string): Promise<Uint8Array | null> {
		const adapter = this.plugin.app.vault.adapter;
		const p = this.fullPath(path);
		if (!(await adapter.exists(p))) return null;
		return new Uint8Array(await adapter.readBinary(p));
	}

	async put(path: string, data: Uint8Array): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		await this.ensureDirs(path);
		await adapter.writeBinary(this.fullPath(path), toArrayBuffer(data));
	}

	async remove(path: string): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		const p = this.fullPath(path);
		if (await adapter.exists(p)) await adapter.remove(p);
	}

	private async ensureDirs(path: string): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		const parts = `shadow/${path}`.split("/").slice(0, -1);
		let current = this.plugin.manifest.dir ?? "";
		for (const part of parts) {
			current = `${current}/${part}`;
			if (!(await adapter.exists(current))) {
				await adapter.mkdir(current).catch(() => {});
			}
		}
	}
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
	if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
		return data.buffer as ArrayBuffer;
	}
	return data.slice().buffer as ArrayBuffer;
}
