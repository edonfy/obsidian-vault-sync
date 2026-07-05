# obsidian-vault-sync

Obsidian 社区插件：把 Vault 同步到用户自有的 Cloudflare R2 / S3 兼容存储。无服务端——所有同步智能（三方比较、冲突裁决、墓碑、未来的加密）都在插件客户端。

## 必读文档（按顺序）

1. [docs/ROADMAP.md](docs/ROADMAP.md) — 里程碑与当前进度（M1–M5 已完成;下一个是 M6 端到端加密;社区市场提交步骤在 docs/RELEASE.md）
2. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 模块结构、远端布局、决策表、同步算法
3. [docs/DESIGN.md](docs/DESIGN.md) — 设计决策与理由、M3–M5 预案
4. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — 工作流、踩坑记录、测试矩阵

## 命令

- `npm test` — 全部测试（含多设备收敛 fuzz），改动引擎后必须全绿
- `npm run build` — 类型检查 + 打包 main.js
- 部署手测：`cp main.js manifest.json ~/dev/obsidian/EdonFly/.obsidian/plugins/r2-vault-sync/`

## 铁律

- `src/engine/` 保持零 Obsidian 依赖（仿真测试的前提）；任何模块若会被测试 import，不得间接 import `obsidian` 包（它是纯类型包，无运行时）。
- 引擎/存储格式改动：先加仿真场景（tests/sim/）或跑 fuzz，绿了再碰真实后端。
- HTTP 只走 `requestUrl`（CORS）；不引入 aws-sdk；ETag 只做相等比较。
- 远端格式变更必须升 `config.json` 的 `formatVersion`，让旧客户端拒绝同步而不是误读。
- tests/sigv4.test.ts 的两个 AWS 官方向量永远不许失败。
