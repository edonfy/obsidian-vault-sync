# Vault Sync (R2)

Sync your Obsidian vault to your own Cloudflare R2 (or any S3-compatible) storage. No third-party server — your data goes straight from your device to your bucket.

**Current status: v0.3.0.** Multi-device convergence, deletion tombstones, diff3 auto-merge, conflict copies, automatic sync, per-file version history with restore, and selective sync — all fuzz-tested. End-to-end encryption is next; storage is plaintext until then. See the roadmap below.

**Documentation** (中文): [roadmap & status](docs/ROADMAP.md) · [architecture](docs/ARCHITECTURE.md) · [design rationale](docs/DESIGN.md) · [development guide](docs/DEVELOPMENT.md)

## Setup (Cloudflare R2)

1. In the Cloudflare dashboard, create an R2 bucket (e.g. `obsidian-sync`).
2. Create an R2 API token: **R2 → Manage R2 API Tokens → Create API Token**, permission **Object Read & Write**, scoped to your bucket. Note the *Access Key ID* and *Secret Access Key*.
3. Copy your *Account ID* (shown on the R2 overview page).
4. In Obsidian: **Settings → Vault Sync (R2)**, fill in account ID, bucket, access key ID and secret access key. Set a *remote prefix* (e.g. the vault name) if you want several vaults in one bucket.
5. Click **Test** to verify the connection, then run the **Sync now** command (or the ribbon icon).

For MinIO or another S3-compatible store, set *Custom endpoint* instead of the account ID and adjust *Region*.

## Install (manual, while unreleased)

```
npm install
npm run build
mkdir -p <YourVault>/.obsidian/plugins/vault-sync
cp main.js manifest.json <YourVault>/.obsidian/plugins/vault-sync/
```

Then enable "Vault Sync (R2)" in **Settings → Community plugins**.

## How it works

- Remote layout: `objects/<vault-path>` per file, `tombstones/<vault-path>` deletion markers (pruned after 30 days), plus `config.json` (format version). File content hash and mtime travel as S3 user metadata.
- A local base snapshot (`sync-state.json` in the plugin folder) enables three-way comparison: local vs remote vs last-synced state. Deleting it is safe — the next sync reconciles by content hash, and tombstones prevent deleted files from resurrecting.
- Uploads use conditional writes (`If-Match`) so a concurrent writer is detected, not overwritten.
- Concurrent edits to the same markdown note are auto-merged with diff3 when they don't overlap (a local shadow copy of the last-synced content provides the merge ancestor). Overlapping edits fall back to a conflict copy.
- Conflicts never discard anything: the local edit keeps the canonical path, the other version is saved as `name (conflict <timestamp>).md` and syncs everywhere.
- Edits win over deletions: a file edited offline on one device and deleted on another comes back.
- Version history: before any remote overwrite or delete, the old version is copied server-side to `versions/` (pruned by count and age). Restore any file from the "Version history for current file" command.
- Selective sync: exclude folders or file extensions; excluded paths are never uploaded, downloaded — or deleted.
- The sync engine is pure logic (no Obsidian dependency) and is fuzz-tested: 3 simulated devices doing random creates/edits/deletes in random sync order must always converge to identical vaults.

## Limitations — read before using on real data

- **No encryption yet** — bucket contents are plaintext. The R2 credentials are stored in plain text in the plugin's `data.json` inside your vault.
- Files above the configurable size limit (default 100 MB) are excluded from sync entirely.
- `.obsidian/` configuration is not synced.
- Do **not** combine with iCloud/another sync tool on the same vault.

## Roadmap

~~M2 multi-device convergence~~ → ~~M3 diff3 auto-merge~~ → ~~M4 auto-sync + mobile hardening~~ → ~~M5 version history + selective sync + release prep~~ → M6 end-to-end encryption (Argon2id + AES-256-GCM, encrypted filenames) → M7 WebDAV, frontmatter merge, perf.
