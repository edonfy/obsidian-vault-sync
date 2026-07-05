# 发布到 Obsidian 社区插件市场 — 操作清单

> 代码侧已备齐：MIT LICENSE、`.github/workflows/release.yml`（打 tag 自动构建发 Release）、英文 README、`manifest.json`/`versions.json`。以下步骤需要 GitHub 账号操作。

## 一、发布前自检（每次发版都过一遍）

- [ ] `pnpm test` 全绿、`pnpm build` 通过
- [ ] `manifest.json` / `package.json` / `versions.json` 三处版本号一致且已更新
- [ ] README 的 Limitations 与实际行为一致（尤其：**尚未加密**的警告）
- [ ] 在真实 vault 上手测一轮：双设备同步、冲突、版本恢复

## 二、首次发布

1. **建 GitHub 公开仓库**（社区插件必须公开源码）：
   ```bash
   cd ~/dev/obsidian-vault-sync
   gh repo create obsidian-vault-sync --public --source . --push
   ```
2. **检查插件 id 是否被占用**：在 [obsidianmd/obsidian-releases](https://github.com/obsidianmd/obsidian-releases) 仓库的 `community-plugins.json` 里搜 `"id": "vault-sync"`。若已存在，改 `manifest.json` 的 `id`（如 `r2-vault-sync`）——**id 一旦发布不可更改**，改完记得同步改本清单和已装插件目录名。
3. **打 tag 触发 Release**（tag 名 = 版本号，无 `v` 前缀，Obsidian 的约定）：
   ```bash
   git tag 0.3.0 && git push origin 0.3.0
   ```
   等 Actions 跑完，确认 Release 附件里有 `main.js`、`manifest.json`、`versions.json` 三个文件。
4. **提交收录 PR**：fork [obsidianmd/obsidian-releases](https://github.com/obsidianmd/obsidian-releases)，在 `community-plugins.json` 末尾追加：
   ```json
   {
     "id": "vault-sync",
     "name": "Vault Sync (R2)",
     "author": "edonfy",
     "description": "Sync your vault to your own Cloudflare R2 / S3-compatible storage.",
     "repo": "<你的GitHub用户名>/obsidian-vault-sync"
   }
   ```
   按 PR 模板勾选自检项，提交后等官方 bot 校验 + 人工审核（通常数周）。

## 三、后续版本

改版本号（manifest/package/versions 三处）→ commit → 打 tag → push tag。审核通过后市场自动拉取新 Release，无需再提 PR。

## 四、审核常见退回点（本项目已规避，改动时别破坏）

- `manifest.json` 的 `name`/`description` 不要含 "Obsidian"/"plugin" 字样，description 以动词开头
- 不用 `innerHTML`、不引入运行时 Node API（`isDesktopOnly: false` 会被查）
- 网络请求必须走 `requestUrl`；默认设置不能悄悄向第三方发数据（我们只连用户自己配置的存储 ✓）
- 敏感信息：README 已声明凭证明文存储于 data.json 并建议单桶最小权限 Token

## 五、发布后

- README 顶部加安装徽章/市场链接
- 在 BRAT 用户群体里先小范围试用再宣传（GitHub 被墙环境可提示用户配代理或用 BRAT 的镜像）
