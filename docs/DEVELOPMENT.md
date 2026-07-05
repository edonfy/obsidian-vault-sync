# 开发指南与注意事项

## 常用命令

```bash
npm install          # 首次
npm test             # vitest：签名向量 + 决策表 + 场景 + fuzz（必须全绿才算完成）
npm run build        # tsc 类型检查 + esbuild 产出 main.js
npm run dev          # esbuild watch 模式
```

部署到测试 vault（本机 vault 在 `~/dev/obsidian/EdonFly`）：

```bash
npm run build && cp main.js manifest.json ~/dev/obsidian/EdonFly/.obsidian/plugins/r2-vault-sync/
```

然后在 Obsidian 里重新启用插件（或 Cmd+R 重载）。调试日志：打开开发者控制台，前缀 `vault-sync:`。

## 开发工作流（重要）

1. **引擎改动先写仿真测试**（tests/sim/scenarios.test.ts 加场景，或直接跑 fuzz）。引擎 bug 在内存里复现比在真实 R2 上排查快一个数量级。
2. fuzz 挂了：失败信息里有种子号，种子确定即可稳定复现；缩小 `PATH_POOL`/轮数定位。
3. 只有仿真全绿后才部署到真 vault 手测。
4. 决策表（planner）任何改动都要在 tests/planner.test.ts 里逐行补断言——它是行为规范的可执行版本。

## 踩过的坑（勿重蹈）

- **`obsidian` npm 包是纯类型包**，没有运行时入口。任何被测试 import 的模块都不能（间接）import 它——纯逻辑一律拆到不含 obsidian import 的文件（xml.ts 就是这么来的）。引擎保持零 obsidian 依赖。
- **HTTP 必须走 `requestUrl`**，不要用 fetch/axios：CORS 在移动端 webview 会直接堵死，requestUrl 是原生请求不受限。
- **不要引入 aws-sdk**：体积、Node API 依赖都不适合插件环境。SigV4 已手写并用 AWS 官方文档向量锁定（tests/sigv4.test.ts），改签名逻辑必须保持这两个向量通过。
- **SigV4 细节**：canonical path 每段 RFC3986 编码（`!'()*` 也要编码，encodeURIComponent 不够）；签名的 path/query 必须和实际请求 URL 完全一致；payload hash 用 signed payload。
- **ETag 只做相等比较**，永远不要解析它（multipart 上传后就不是 MD5 了）。
- **Uint8Array → ArrayBuffer 要小心 byteOffset**：subarray/slice 出来的视图直接 `.buffer` 会拿到超界数据，用 `toArrayBuffer()` 辅助函数（s3.ts / obsidianVault.ts 各有一份）。
- **vitest 跑在 Node 里**：没有 DOMParser（所以 XML 用正则解析），`crypto.subtle` 来自 globalThis（Node 18+ 才有）。
- **冲突副本命名带毫秒**：降到秒级会导致多设备同秒冲突生成同名不同内容的副本，级联出副本的副本。
- **删除顺序是崩溃安全的一部分**：删对象→写墓碑；上传复活→删墓碑。改动 executor 顺序前先读 DESIGN.md §3.4/§3.5 的推理。
- **`plugin.manifest.dir`** 是插件目录相对路径，状态/影子文件读写走 `vault.adapter`，不要用 Node fs。
- **vault 事件注册必须放在 `onLayoutReady` 之后**：启动索引阶段每个文件都会发 create 事件，提前注册会触发无意义的同步风暴。
- **自触发抑制靠 `syncing` 标志**：引擎下载写盘会触发 modify/create 事件，同步期间的事件一律忽略；改触发逻辑时别丢了这个判断。
- **大小上限剔除必须连基线一起剔**（sync.ts 里 planBase 的由来）：只剔 locals/remotes 会被 planner 解读为双侧删除 → 误删。改 maxFileSize 逻辑前先看 merge-scenarios.test.ts 的守护用例。
- **`vault.on(...)` 的事件名是逐个重载**，传联合类型字符串会 TS2769，只能一个一个注册。

## 行为语义备忘（用户可见的约定）

- 编辑胜过删除；冲突永不丢数据（副本兜底）；伪冲突（两边内容相同）静默收编。
- 基线状态文件（sync-state.json）可随时删除，代价是下轮全量对账。
- `formatVersion`/`encryption` 不匹配 → 拒绝同步并明确报错，绝不猜测格式。
- 同步范围 = `vault.getFiles()`（不含 `.obsidian/` 与点开头目录）；空文件夹不同步。

## 测试矩阵现状

| 层 | 文件 | 内容 |
|---|---|---|
| 签名 | tests/sigv4.test.ts | AWS 官方 2 向量 + URI 编码边界 |
| 决策 | tests/planner.test.ts | 决策表全行 + 墓碑 6 规则 |
| 解析 | tests/xml.test.ts | LIST XML/实体/路径安全 |
| 合并 | tests/merge.test.ts | diff3 干净合并/重叠/同改/可合并判定 |
| 场景 | tests/sim/scenarios.test.ts | 传播/编辑胜删除/冲突/复活防护/TTL/状态丢失 |
| 合并场景 | tests/sim/merge-scenarios.test.ts | 双端不重叠合并/重叠退副本/影子缺失/三设备收敛/大小上限防误删 |
| 收敛 | tests/sim/fuzz.test.ts | 25 种子 × 3 设备随机操作 → 必须收敛且远端镜像一致 |

尚无覆盖：S3Adapter 的 HTTP 层（依赖 requestUrl，需真实后端或 mock；目前靠真 R2 手测）、Obsidian API 封装层（vault/state/shadow 的 adapter 实现）、main.ts 触发逻辑。

## 安全备忘

- R2 凭证明文存 vault 内 `data.json`（M3 会缓解但不根除——插件 data.json 天生如此，README 已警告用户）。建议用户用**仅限单桶权限**的 R2 Token。
- 远端路径写入本地前有 `isSafeVaultPath` 过滤（`..`/绝对路径/反斜杠），改动下载逻辑时保持该检查在最前面。
- 同一 vault 禁止叠加其他同步工具，文档需持续强调。
