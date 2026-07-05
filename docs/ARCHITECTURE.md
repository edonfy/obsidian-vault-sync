# 架构与代码导览

> 描述**当前已实现**的系统。设计理由见 [DESIGN.md](DESIGN.md)。

## 1. 模块结构

```
src/
├── engine/                 # 同步引擎 —— 纯逻辑，零 Obsidian 依赖，全部可单测
│   ├── types.ts            # BaseRecord/BaseState、VaultPort、StatePort、ShadowPort 接口
│   ├── planner.ts          # 三方决策表（纯函数 plan()），M2 起含墓碑规则
│   ├── merge.ts            # diff3 三方合并（node-diff3）+ 可合并文件判定
│   ├── ignore.ts           # 选择性同步过滤器（纯函数，settings 文本 → 匹配器）
│   ├── versions.ts         # 版本 key 布局、列举、修剪（纯逻辑）
│   └── sync.ts             # 编排器 runSync()：扫描→LIST→plan→并发执行→存基线
├── storage/
│   ├── types.ts            # StorageAdapter 接口、ObjectInfo、错误类型
│   ├── sigv4.ts            # 手写 AWS SigV4 签名（Web Crypto，纯函数）
│   ├── xml.ts              # ListObjectsV2 XML 解析（纯函数，独立于 obsidian 包）
│   └── s3.ts               # R2/S3 适配器，HTTP 走 obsidian requestUrl
├── vault/obsidianVault.ts  # VaultPort 的 Obsidian 实现（读写/建目录/回收站删除）
├── state/stateStore.ts     # StatePort 实现：基线 JSON 存插件目录 sync-state.json
├── state/shadowStore.ts    # ShadowPort 实现：影子副本树 plugin目录/shadow/<路径>
├── settings.ts             # 设置页 + 配置校验 + endpoint/前缀解析
└── main.ts                 # 插件入口：命令/ribbon/状态栏/通知/自动触发

tests/
├── sigv4.test.ts           # AWS 官方文档签名向量（2 个）+ uriEncode
├── planner.test.ts         # 决策表逐行覆盖（含墓碑规则）
├── xml.test.ts             # LIST 解析、实体解码、路径安全
└── sim/                    # 仿真框架 —— 质量生命线
    ├── memory.ts           # MemoryStorage/MemoryVault/MemoryState/SimDevice
    │                       #   + 共享逻辑时钟 Clock + syncUntilQuiet()
    ├── scenarios.test.ts   # 13 个多设备场景
    ├── merge-scenarios.test.ts # 自动合并/大小上限场景（6 个）
    └── fuzz.test.ts        # 25 种子 × 3 设备 × 随机操作收敛性测试
```

**关键边界**：`engine/` 只认识四个接口（`VaultPort`、`StatePort`、`ShadowPort`、`StorageAdapter`），既不 import obsidian 也不 import s3.ts。仿真测试用内存实现替换全部四者，引擎无感知。新功能先在仿真里跑通再接真实现。

## 2. 远端布局（bucket 内）

```
<remotePrefix>/
├── config.json           # 明文 { formatVersion: 1, encryption: "none", createdAt }
├── objects/<vault路径>    # 每文件一个对象；用户元数据 x-amz-meta-sha256 / x-amz-meta-mtime
├── tombstones/<vault路径> # 删除墓碑（零字节）；LIST 的 LastModified 即删除时间
└── versions/<vault路径>/<13位时间戳>-<etag前8>   # 历史版本（覆盖/删除前 CopyObject 存入）
```

- `formatVersion`/`encryption` 不匹配时 `ensureRemoteConfig` 直接抛错拒绝同步——这是未来格式演进的安全阀。
- ETag：单次 PUT 时 R2/S3 返回内容 MD5。引擎只做**相等性比较**（是否和基线记录一致），从不解析其含义。

## 3. 本地状态

`.obsidian/plugins/vault-sync/sync-state.json`：`{ version: 1, base: { <路径>: { hash, etag, mtime, size } } }`。

- `hash` = 上次同步时本地内容 SHA-256；`etag` = 对应的远端 ETag。
- **丢失可自愈**：无基线时引擎按内容哈希对账（both-new 冲突流程里哈希相同 → 直接收编为基线）。
- R2 凭证在 `data.json`（明文，M5 前的已知问题）。
- 影子副本树在 `.obsidian/plugins/vault-sync/shadow/`（可整体删除，只影响自动合并直到下次同步）。

## 4. 同步算法（runSync 一轮）

1. `ensureRemoteConfig`：读/建 `config.json`，版本不符即中止。
2. 加载基线；扫描 vault：`mtime+size` 与基线一致 → 跳过哈希（快路径），否则读文件算 SHA-256。
3. LIST `objects/` 与 `tombstones/`；墓碑超过 30 天 TTL 顺手删除；不安全路径（`..`、绝对路径、反斜杠）丢弃。
4. `plan()` 产出动作列表（决策表见下）。
5. 并发执行（默认 4 路）；412（输掉条件写竞争）记入 `conflicts` 下轮重试，其他错误记入 `errors`。
6. `finally` 里保存基线（部分成功也持久化）。

### 决策表（planner.ts，L=本地 R=远端 相对基线的变化）

| L \ R | 未变 | 已变 | 已删 |
|---|---|---|---|
| **未变** | 无（mtime 漂移→touchBase） | download | deleteLocal |
| **已变** | upload (If-Match) | **conflict** | upload（复活，清墓碑） |
| **已删** | deleteRemote+写墓碑 | download（编辑胜删除） | dropBase |

无基线时：仅本地 → upload (If-None-Match:*)；仅远端 → download；两边都有 → conflict(both-new)；本地+墓碑 → mtime 比墓碑新则 upload+清墓碑，否则 deleteLocal。活对象与墓碑并存 → deleteTombstone（自愈）。

### 冲突执行流程（sync.ts resolveConflict，阶梯式）

1. GET 远端对象，比较双方内容哈希；相同 → 收编基线，结束（伪冲突）。
2. **diff3 自动合并**（仅 both-changed、.md/.txt、≤1MB、影子副本存在且哈希==基线哈希）：干净合并 → 条件写上传合并结果再写本地（合并结果恰等于远端时只写本地）；有重叠冲突区 → 进入第 3 步。
3. **先** PUT 本地版本抢正主路径（`If-Match` 刚读到的 ETag）；412 → 什么都不留，下轮重试。
4. 成功后**才**把远端旧版写为本地 `名字 (conflict YYYY-MM-DD HH-MM-SS-mmm).扩展名`（重名追加 ` 2`、` 3`），它作为新文件在后续轮次同步到所有设备。

### 影子副本（ShadowPort）

diff3 需要共同祖先的**内容**，基线只有哈希。凡是基线内容已知的执行路径（upload/download/合并/伪冲突收编/副本兜底）都会同步更新影子；delete/dropBase 时清除。影子是纯缓存：读出后先验哈希（== 基线 hash）才可用，缺失或陈旧只是那个文件退回冲突副本路径。

### 大文件上限（maxFileSize）

超限路径（本地扫描或远端 LIST 发现）从 locals、remotes **和参与规划的基线**中整体剔除并记入 `skipped`。若只从两侧剔除而基线保留，planner 会把它解读成"双侧删除"而误删——这是个已被场景测试锁定的危险边界。

### 版本历史（engine/versions.ts + versionRemote）

覆盖（upload ifMatch）、删除（deleteRemote）、冲突抢占、合并上传四个写点，在动手前先 `storage.copy()` 旧对象到 `versions/`（S3 CopyObject，服务端复制）。写入后按策略（每文件 N 份 + 最大天数）对该文件前缀做惰性修剪——成本摊到写操作上，避免全局扫描。版本化是 best-effort：失败只记日志，绝不阻塞同步。恢复走 UI（main.ts 的 SuggestModal），恢复动作只写本地文件，被替换的当前内容会在下轮同步时自动进入版本历史，所以恢复也不丢数据。

### 选择性同步（engine/ignore.ts）

`buildIgnoreFilter(文件夹文本, 扩展名文本)` 生成纯函数过滤器。被排除路径与超限路径同机制处理：从 locals、remotes、tombstones **和参与规划的基线**中整体剔除（含只在基线中出现的路径）——否则会被解读为删除。已同步后再排除的文件在两侧和远端原样保留。

### 自动触发（main.ts）

- vault create/modify/delete/rename 事件 → 10s debounce → 静默同步；注册在 `onLayoutReady` 之后（启动索引会对每个文件发 create 事件）。
- 自触发抑制：`syncing` 期间的事件直接忽略（引擎写盘触发的正是这些事件）。
- 轮询：30s 心跳检查距上次同步是否超过配置间隔（改设置即时生效，无需重载）。
- 静默模式：自动同步仅在有活动/冲突/错误时弹通知；失败只进状态栏。

## 5. 存储适配层

`StorageAdapter`：`list(prefix, maxKeys?)` / `head` / `get` / `put(key, data, {meta, ifMatch, ifNoneMatch})` / `delete`。

S3Adapter 要点：path-style URL（`endpoint/bucket/key`）、SigV4 签名头认证（signed payload）、LIST 分页（continuation-token）、条件写遇 501 降级重试无条件写、404 返回 null、XML 用正则+实体解码解析（刻意不用 DOMParser——Node 测试环境没有）。

## 6. 仿真框架约定（tests/sim）

- 全局单调 `Clock`（1ms/写操作），同时充当 vault mtime、对象 LastModified 和 `runSync` 注入时钟 → 全部确定性。
- `MemoryStorage` 的 ETag = 内容 SHA-256 前 16 位（模拟"同内容同 ETag"），严格实现 `ifMatch`/`ifNoneMatch` 语义。
- `syncUntilQuiet(devices, maxRounds)`：轮转同步直到一整轮零活动（activity 含 merged），超轮数即判定不收敛抛错——**收敛性就是靠它断言的**。
- `SimDevice` 自带 MemoryShadow，自动合并在仿真里默认启用。
- fuzz 不收敛时：种子是确定的，直接用该种子在测试里复现调试。
