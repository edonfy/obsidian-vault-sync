import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type VaultSyncPlugin from "./main";

export interface VaultSyncSettings {
	accountId: string;
	/** Optional full endpoint override for MinIO / other S3-compatible stores. */
	endpoint: string;
	bucket: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
	/** Prefix inside the bucket, so multiple vaults can share one bucket. */
	remotePrefix: string;
	autoSync: boolean;
	syncIntervalMinutes: number;
	syncOnStart: boolean;
	autoMerge: boolean;
	maxFileSizeMB: number;
	versionHistory: boolean;
	maxVersionsPerFile: number;
	versionMaxAgeDays: number;
	/** One folder per line, relative to the vault root. */
	excludeFolders: string;
	/** Comma or newline separated extensions, dot optional. */
	excludeExtensions: string;
}

export const DEFAULT_SETTINGS: VaultSyncSettings = {
	accountId: "",
	endpoint: "",
	bucket: "",
	region: "auto",
	accessKeyId: "",
	secretAccessKey: "",
	remotePrefix: "",
	autoSync: true,
	syncIntervalMinutes: 5,
	syncOnStart: true,
	autoMerge: true,
	maxFileSizeMB: 100,
	versionHistory: true,
	maxVersionsPerFile: 10,
	versionMaxAgeDays: 90,
	excludeFolders: "",
	excludeExtensions: "",
};

export function resolveEndpoint(s: VaultSyncSettings): string {
	if (s.endpoint.trim()) return s.endpoint.trim();
	return `https://${s.accountId.trim()}.r2.cloudflarestorage.com`;
}

export function resolveRemoteRoot(s: VaultSyncSettings): string {
	const prefix = s.remotePrefix.trim().replace(/^\/+|\/+$/g, "");
	return prefix ? `${prefix}/` : "";
}

export function validateSettings(s: VaultSyncSettings): string | null {
	if (!s.accountId.trim() && !s.endpoint.trim()) {
		return "Set either a Cloudflare account ID or a custom endpoint.";
	}
	if (!s.bucket.trim()) return "Bucket name is required.";
	if (!s.accessKeyId.trim() || !s.secretAccessKey.trim()) {
		return "Access key ID and secret access key are required.";
	}
	return null;
}

export class VaultSyncSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: VaultSyncPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Cloudflare account ID")
			.setDesc("Used to build the R2 endpoint <account-id>.r2.cloudflarestorage.com.")
			.addText((t) =>
				t.setValue(this.plugin.settings.accountId).onChange(async (v) => {
					this.plugin.settings.accountId = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Custom endpoint (optional)")
			.setDesc("Overrides the account ID. For MinIO or other S3-compatible storage, e.g. https://s3.example.com")
			.addText((t) =>
				t.setValue(this.plugin.settings.endpoint).onChange(async (v) => {
					this.plugin.settings.endpoint = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Bucket").addText((t) =>
			t.setValue(this.plugin.settings.bucket).onChange(async (v) => {
				this.plugin.settings.bucket = v;
				await this.plugin.saveSettings();
			})
		);

		new Setting(containerEl)
			.setName("Region")
			.setDesc('Keep "auto" for R2.')
			.addText((t) =>
				t.setValue(this.plugin.settings.region).onChange(async (v) => {
					this.plugin.settings.region = v || "auto";
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Access key ID").addText((t) =>
			t.setValue(this.plugin.settings.accessKeyId).onChange(async (v) => {
				this.plugin.settings.accessKeyId = v;
				await this.plugin.saveSettings();
			})
		);

		new Setting(containerEl)
			.setName("Secret access key")
			.setDesc("Stored in plain text in this plugin's data.json inside your vault.")
			.addText((t) => {
				t.inputEl.type = "password";
				t.setValue(this.plugin.settings.secretAccessKey).onChange(async (v) => {
					this.plugin.settings.secretAccessKey = v;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("Remote prefix")
			.setDesc("Folder inside the bucket for this vault, so one bucket can hold several vaults. Example: my-vault")
			.addText((t) =>
				t.setValue(this.plugin.settings.remotePrefix).onChange(async (v) => {
					this.plugin.settings.remotePrefix = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Sync behavior").setHeading();

		new Setting(containerEl)
			.setName("Auto sync")
			.setDesc("Sync automatically after edits (10s debounce) and on a timer.")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.autoSync).onChange(async (v) => {
					this.plugin.settings.autoSync = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Sync interval (minutes)")
			.setDesc("How often to poll for changes made on other devices.")
			.addSlider((s) =>
				s
					.setLimits(1, 60, 1)
					.setValue(this.plugin.settings.syncIntervalMinutes)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.plugin.settings.syncIntervalMinutes = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Sync on startup")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.syncOnStart).onChange(async (v) => {
					this.plugin.settings.syncOnStart = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Auto-merge markdown")
			.setDesc("Merge concurrent edits to the same note with diff3 when they don't overlap; otherwise a conflict copy is created.")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.autoMerge).onChange(async (v) => {
					this.plugin.settings.autoMerge = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Max file size (MB)")
			.setDesc("Files larger than this are left out of sync entirely (they are never deleted on either side).")
			.addText((t) =>
				t.setValue(String(this.plugin.settings.maxFileSizeMB)).onChange(async (v) => {
					const parsed = Number(v);
					if (Number.isFinite(parsed) && parsed > 0) {
						this.plugin.settings.maxFileSizeMB = parsed;
						await this.plugin.saveSettings();
					}
				})
			);

		new Setting(containerEl).setName("Version history").setHeading();

		new Setting(containerEl)
			.setName("Keep version history")
			.setDesc("Copy the previous remote version before every overwrite or delete, so any file can be restored.")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.versionHistory).onChange(async (v) => {
					this.plugin.settings.versionHistory = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Versions per file")
			.addSlider((s) =>
				s
					.setLimits(1, 50, 1)
					.setValue(this.plugin.settings.maxVersionsPerFile)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.plugin.settings.maxVersionsPerFile = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Version age limit (days)")
			.addSlider((s) =>
				s
					.setLimits(7, 365, 1)
					.setValue(this.plugin.settings.versionMaxAgeDays)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.plugin.settings.versionMaxAgeDays = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl).setName("Selective sync").setHeading();

		new Setting(containerEl)
			.setName("Excluded folders")
			.setDesc("One folder per line, relative to the vault root. Excluded paths are never uploaded, downloaded or deleted.")
			.addTextArea((t) => {
				t.inputEl.rows = 3;
				t.setValue(this.plugin.settings.excludeFolders).onChange(async (v) => {
					this.plugin.settings.excludeFolders = v;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("Excluded extensions")
			.setDesc("Comma separated, e.g. mp4, zip")
			.addText((t) =>
				t.setValue(this.plugin.settings.excludeExtensions).onChange(async (v) => {
					this.plugin.settings.excludeExtensions = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Test connection")
			.setDesc("Performs a one-object list against the bucket.")
			.addButton((b) =>
				b.setButtonText("Test").onClick(async () => {
					const problem = validateSettings(this.plugin.settings);
					if (problem) {
						new Notice(problem);
						return;
					}
					b.setDisabled(true);
					try {
						await this.plugin.buildAdapter().list(resolveRemoteRoot(this.plugin.settings), 1);
						new Notice("Connection OK.");
					} catch (e) {
						new Notice(`Connection failed: ${String(e)}`);
					} finally {
						b.setDisabled(false);
					}
				})
			);
	}
}
