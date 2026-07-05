import { Notice, Plugin } from "obsidian";
import { runSync, SyncResult } from "./engine/sync";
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
