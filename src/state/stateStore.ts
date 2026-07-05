import { Plugin } from "obsidian";
import { BaseState, StatePort } from "../engine/types";

interface StateFile {
	version: number;
	base: BaseState;
}

/**
 * Base-snapshot store, kept as JSON next to the plugin. Losing it is safe:
 * the next sync degrades to a first-sync reconciliation by content hash.
 */
export class PluginStateStore implements StatePort {
	constructor(private readonly plugin: Plugin, private readonly fileName = "sync-state.json") {}

	private get path(): string {
		return `${this.plugin.manifest.dir}/${this.fileName}`;
	}

	async load(): Promise<BaseState> {
		const adapter = this.plugin.app.vault.adapter;
		if (!(await adapter.exists(this.path))) return {};
		try {
			const parsed = JSON.parse(await adapter.read(this.path)) as StateFile;
			return parsed.version === 1 && parsed.base ? parsed.base : {};
		} catch (e) {
			console.warn("vault-sync: state file unreadable, starting fresh", e);
			return {};
		}
	}

	async save(state: BaseState): Promise<void> {
		const payload: StateFile = { version: 1, base: state };
		await this.plugin.app.vault.adapter.write(this.path, JSON.stringify(payload));
	}
}
