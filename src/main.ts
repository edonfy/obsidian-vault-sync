import { App, Notice, Plugin, SuggestModal, TFile } from "obsidian";
import { runSync, SyncResult } from "./engine/sync";
import { buildIgnoreFilter } from "./engine/ignore";
import { listVersions, VersionEntry } from "./engine/versions";
import { S3Adapter } from "./storage/s3";
import { PluginStateStore } from "./state/stateStore";
import { PluginShadowStore } from "./state/shadowStore";
import { ObsidianVaultPort } from "./vault/obsidianVault";
import {
	DEFAULT_SETTINGS,
	resolveEndpoint,
	resolveRemoteRoot,
	validateSettings,
	VaultSyncSettings,
	VaultSyncSettingTab,
} from "./settings";

const DEBOUNCE_MS = 10_000;
const INTERVAL_TICK_MS = 30_000;

export default class VaultSyncPlugin extends Plugin {
	settings: VaultSyncSettings = { ...DEFAULT_SETTINGS };
	private statusBarEl: HTMLElement | null = null;
	private syncing = false;
	private debounceTimer: number | null = null;
	private lastSyncAt = 0;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addSettingTab(new VaultSyncSettingTab(this.app, this));

		this.statusBarEl = this.addStatusBarItem();
		this.setStatus("idle");

		this.addRibbonIcon("refresh-cw", "Sync vault now", () => void this.syncNow());
		this.addCommand({
			id: "sync-now",
			name: "Sync now",
			callback: () => void this.syncNow(),
		});
		this.addCommand({
			id: "version-history",
			name: "Version history for current file",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) void this.showVersionHistory(file);
				return true;
			},
		});

		// Register triggers only once the workspace is ready: during startup
		// Obsidian fires a create event per indexed file, which must not be
		// mistaken for user edits.
		this.app.workspace.onLayoutReady(() => {
			const changed = () => this.onVaultChanged();
			this.registerEvent(this.app.vault.on("create", changed));
			this.registerEvent(this.app.vault.on("modify", changed));
			this.registerEvent(this.app.vault.on("delete", changed));
			this.registerEvent(this.app.vault.on("rename", changed));
			this.registerInterval(
				window.setInterval(() => void this.onIntervalTick(), INTERVAL_TICK_MS)
			);
			if (this.settings.syncOnStart) void this.syncNow(true);
		});
	}

	onunload(): void {
		if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
	}

	/** Vault change → debounced auto sync. Our own sync writes are suppressed. */
	private onVaultChanged(): void {
		if (this.syncing || !this.settings.autoSync) return;
		if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
		this.debounceTimer = window.setTimeout(() => {
			this.debounceTimer = null;
			void this.syncNow(true);
		}, DEBOUNCE_MS);
	}

	private async onIntervalTick(): Promise<void> {
		if (!this.settings.autoSync || this.syncing) return;
		const intervalMs = Math.max(1, this.settings.syncIntervalMinutes) * 60_000;
		if (Date.now() - this.lastSyncAt >= intervalMs) await this.syncNow(true);
	}

	buildAdapter(): S3Adapter {
		return new S3Adapter({
			endpoint: resolveEndpoint(this.settings),
			bucket: this.settings.bucket.trim(),
			region: this.settings.region.trim() || "auto",
			accessKeyId: this.settings.accessKeyId.trim(),
			secretAccessKey: this.settings.secretAccessKey.trim(),
		});
	}

	async syncNow(quiet = false): Promise<void> {
		if (this.syncing) {
			if (!quiet) new Notice("Sync already running.");
			return;
		}
		const problem = validateSettings(this.settings);
		if (problem) {
			if (!quiet) new Notice(`Vault Sync: ${problem}`);
			return;
		}

		this.syncing = true;
		this.setStatus("syncing…");
		try {
			const result = await runSync({
				vault: new ObsidianVaultPort(this.app),
				storage: this.buildAdapter(),
				state: new PluginStateStore(this),
				shadow: this.settings.autoMerge ? new PluginShadowStore(this) : undefined,
				remoteRoot: resolveRemoteRoot(this.settings),
				maxFileSize: this.settings.maxFileSizeMB * 1024 * 1024,
				ignore: buildIgnoreFilter(this.settings.excludeFolders, this.settings.excludeExtensions),
				versions: this.settings.versionHistory
					? {
							maxPerFile: this.settings.maxVersionsPerFile,
							maxAgeDays: this.settings.versionMaxAgeDays,
						}
					: undefined,
				log: (msg) => console.log(`vault-sync: ${msg}`),
			});
			this.lastSyncAt = Date.now();
			this.report(result, quiet);
			this.setStatus(`synced ${new Date().toLocaleTimeString()}`);
		} catch (e) {
			console.error("vault-sync: sync failed", e);
			// Auto syncs fail quietly (flaky network on mobile would spam
			// notices); the status bar still shows the failure.
			if (!quiet) new Notice(`Vault Sync failed: ${String(e)}`);
			this.setStatus("failed");
		} finally {
			this.syncing = false;
		}
	}

	private report(r: SyncResult, quiet: boolean): void {
		const parts: string[] = [];
		if (r.uploaded) parts.push(`↑${r.uploaded}`);
		if (r.downloaded) parts.push(`↓${r.downloaded}`);
		if (r.merged) parts.push(`⇄${r.merged} merged`);
		if (r.deletedLocal) parts.push(`local −${r.deletedLocal}`);
		if (r.deletedRemote) parts.push(`remote −${r.deletedRemote}`);

		const hadActivity =
			parts.length > 0 || r.conflictCopies.length > 0 || r.conflicts.length > 0 || r.errors.length > 0;
		if (!quiet || hadActivity) {
			if (parts.length || !quiet) {
				new Notice(`Vault Sync: ${parts.length ? parts.join("  ") : "Already up to date"}`);
			}
		}

		if (r.conflictCopies.length) {
			new Notice(
				`Vault Sync: ${r.conflictCopies.length} conflict(s) — other version saved as:\n` +
					r.conflictCopies.slice(0, 5).join("\n"),
				10000
			);
		}
		if (r.conflicts.length) {
			new Notice(
				`Vault Sync: ${r.conflicts.length} file(s) hit a write race and will retry next sync.`,
				10000
			);
			console.warn("vault-sync: deferred conflicts", r.conflicts);
		}
		if (r.skipped.length) {
			console.warn("vault-sync: skipped oversized files", r.skipped);
		}
		if (r.errors.length) {
			new Notice(`Vault Sync: ${r.errors.length} file(s) failed, see console.`, 10000);
			console.error("vault-sync: errors", r.errors);
		}
	}

	private async showVersionHistory(file: TFile): Promise<void> {
		const problem = validateSettings(this.settings);
		if (problem) {
			new Notice(`Vault Sync: ${problem}`);
			return;
		}
		const storage = this.buildAdapter();
		const root = resolveRemoteRoot(this.settings);
		let versions: VersionEntry[];
		try {
			versions = await listVersions(storage, root, file.path);
		} catch (e) {
			new Notice(`Vault Sync: could not list versions: ${String(e)}`);
			return;
		}
		if (versions.length === 0) {
			new Notice("Vault Sync: no stored versions for this file yet.");
			return;
		}
		new VersionHistoryModal(this.app, versions, async (v) => {
			try {
				const obj = await storage.get(v.key);
				if (!obj) {
					new Notice("Vault Sync: that version no longer exists.");
					return;
				}
				await new ObsidianVaultPort(this.app).write(file.path, obj.data);
				new Notice(
					`Vault Sync: restored "${file.name}" to ${new Date(v.timestamp).toLocaleString()}. ` +
						"The replaced content will be versioned on next sync."
				);
			} catch (e) {
				new Notice(`Vault Sync: restore failed: ${String(e)}`);
			}
		}).open();
	}

	private setStatus(text: string): void {
		this.statusBarEl?.setText(`Sync: ${text}`);
	}

	async loadSettings(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) ?? {}) };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

class VersionHistoryModal extends SuggestModal<VersionEntry> {
	constructor(
		app: App,
		private readonly versions: VersionEntry[],
		private readonly onPick: (v: VersionEntry) => Promise<void>
	) {
		super(app);
		this.setPlaceholder("Pick a version to restore…");
	}

	getSuggestions(query: string): VersionEntry[] {
		const q = query.toLowerCase();
		return this.versions.filter((v) =>
			new Date(v.timestamp).toLocaleString().toLowerCase().includes(q)
		);
	}

	renderSuggestion(v: VersionEntry, el: HTMLElement): void {
		el.createEl("div", { text: new Date(v.timestamp).toLocaleString() });
		el.createEl("small", { text: `${(v.size / 1024).toFixed(1)} KB` });
	}

	onChooseSuggestion(v: VersionEntry): void {
		void this.onPick(v);
	}
}
