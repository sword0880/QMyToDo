# QMyToDo 存储架构、备份和迁移契约

> 版本：1.3 | 更新：2026-12-07
> 第一阶段使用正式本地存储。第二阶段家长端 CloudBase 接入已实现，测试环境待部署。

## 1. 边界与唯一事实源

页面通过 `services/api.js` 访问业务资料，存储设置页通过独立的切换服务处理迁移和连接。

- 离线模式为页面 → API → Repository → `LocalRepository` → `local-state` / `wx-file-driver` → 微信本地用户文件和提交指针。
- CloudBase 模式为页面 → API → Repository → `CloudBaseRepository` → `familyGateway` 云函数 → 云端家庭索引和历史页。

- 离线模式以提交指针指向的本机家庭快照为准。CloudBase 模式以当前设备绑定的云端家庭为准。每台设备只使用当前选定的数据源，连接失败须重试，不自动回退或双写。
- `config/index.js` 保持 `storageProvider: 'local'`。`cloudEnvironmentId` 可提供默认环境 ID，家长保存的设备级偏好优先。迁移、连接或切回离线的记录保存在 `qmytodo.cloudCutover.v1`，有记录时使用其中的环境，暂时禁止修改环境 ID。
- `repositories/index.js` 在每次业务调用时按切换记录选择适配器。迁移至云端期间可读本机资料但暂停写入。切回离线完成之前暂停当前设备的业务读写。
- services/demo-store.js 仅为旧调用兼容别名，不再有另一份存储实现。
- miniprogram/domain 是纯业务规则的唯一前端实现，shared/domain 是 Node 测试兼容导出；避免小程序打包依赖 miniprogramRoot 外文件。
- 当前选择孩子、抽奖待处理 requestId 属于本机 UI 状态，不是家庭业务记录。恢复后通过新的 storageGeneration 隔离旧待处理键。

## 2. Repository 接口（所有方法返回 Promise）

| 方法 | 参数 | 成功结果 | 持久化与事务保证 |
|---|---|---|---|
| bootstrap | 无 | familyId、children、familySettings、tasks | 首次初始化一次，已有数据只读 |
| getDashboard | childId | child、familySettings、businessDate、points、tasks | 一致快照，只读 |
| checkInTask | { childId, taskId, requestId? } | { alreadyCompleted, completion } | 完成记录、正向流水、孩子余额同一事务 |
| getRewards | childId | child、actorType、familySettings、businessDate、points、drawEligibility、prizes、drawRecords | 一致快照，按孩子读取最近 20 条 |
| managePrizes | { childId, action, ...fields } | `list` 返回奖品、设置和各孩子赠送余量。`grantDrawChances` 接收 `quantity`、`requestId` 并返回赠送记录 | 赠送由家长发起，同一家庭相同请求 ID 只发放一次 |
| drawPrize | { childId, requestId, payment? } | { alreadyDrawn, record, pointsAfter } | 积分抽奖扣积分并写流水。赠送抽奖由中奖记录核销一次机会。两种方式均与奖品库存原子提交 |
| updateChildProfile | { childId, nickname?, avatarId?, checkInMode? } | 更新后 child | 原子更新对应孩子 |
| manageTasks | { action, taskId?, title?, icon?, applicableChildIds?, effectiveFrom?, repeat?, weekdays?, enabled?, direction? } | list: tasks + children；save/toggle/delete: task；move: tasks | 查询只读；写入原子更新任务，不删历史 |
| setPointMode | { pointMode } | familySettings（含 pendingPointMode） | 次日生效；同模式可取消待切换 |
| correction | { childId, requestId, kind, completionId?, delta?, reason } | alreadyApplied、record | 原子追加纠错、负向/调整流水及余额；不能重复冲正或负余额 |
| getHistory | { childId, kind, from?, to?, offset?, limit? } | child、rows、total、hasMore、revision | 全量历史分页，按孩子隔离 |

- 参数、返回字段及 Error.message 业务错误码为接口契约；如 CHILD_NOT_FOUND、TASK_NOT_FOUND、INSUFFICIENT_POINTS、DAILY_DRAW_LIMIT_REACHED、NO_AVAILABLE_PRIZES、INVALID_DRAW_REQUEST。
- 不接受客户端直接写余额、中奖结果或库存（奖品管理的库存配置除外）。业务命令返回成功前必须提交全部相关变更；失败拒绝 Promise。不将多个独立 CRUD 当成一个业务事务。
- 单设备所有写命令在同一 JS 执行栈内同步读取、复制、校验、更新；按业务年份拆分事实；写变化的年度版本文件并核对，再写非活动主索引，最终一次 wx.setStorageSync 发布小型提交指针；无 await 窗口；读操作返回独立快照，无直接引用到持久化数据。存储失败向调用方抛出，不返回成功。
- 当重复打卡/抽奖没有状态改动时不写盘、不递增 revision。相同孩子、任务、businessDate 只允许一个有效完成；冲正后新打卡以独立尝试 ID 记录。相同孩子和 requestId 的打卡、抽奖及纠错重试只提交一次。不同请求竞争余额/库存时重新读取最新状态。
- 这是本机单运行时的业务原子性，不是数据库 ACID、断电恢复或多设备锁保证。CloudBase 适配器必须使用服务端事务提供对应多设备语义。
- 本地由模块固定 actorType=parent、actorId=local-parent；不是经过微信认证的身份。历史 local-demo-parent 等值按原样保留。时间固定 Asia/Shanghai，由本机时钟计算（不能防篡改时钟）；旧日期不重算。

## 3. 本地存储与版本演进

| 项目 | 定义 |
|---|---|
| 主索引文件 | wx.env.USER_DATA_PATH/qmytodo-main-0.json、qmytodo-main-1.json 双槽轮换；格式 QMyToDo.YearIndex v1，保存家庭/孩子余额/设置/任务/奖品、集合计数、年度引用及校验值；qmytodo.file-manifest.v1.main 保存活动索引槽位 |
| 年度历史文件 | qmytodo-main-year-YYYY-版本号.json，按 businessDate 保存年度历史。每条事实记录含原数组 sequence，重组保持提交顺序。旧索引仍引用的上一版本保留以供恢复 |
| 旧缓存键 | qmytodo.demo.v1，仅首次兼容迁移，迁移后只读保留为旧证据，不再作为事实源 |
| 快照版本 | schemaVersion=2；revision 从 0 开始，每次成功的业务变更加 1；v1 自动兼容升级 |
| 家庭 | familyId（旧 demo-family 保留；新家庭生成本机 ID）、familySettings |
| 孩子与任务 | children、tasks |
| 事实记录 | completions（任务快照）、corrections（冲正/调整）、pointLedger、drawRecords，以及可选的 drawChanceGrants（家长赠送抽奖机会） |
| 奖品 | prizes，保留软删除记录与历史中奖快照 |
| 恢复前副本 | qmytodo-pre-restore-0.json / -1.json 独立索引与 pre-restore-year-YYYY 版本文件（可验证快照）；异常原始证据按独立副本保存；指针 qmytodo.file-manifest.v1.pre-restore |

腾讯云公开的缓存 API 文档给出的单个缓存键容量为 1 MB、总容量 10 MB（https://intl.cloud.tencent.com/zh/document/product/1219/57698）。正式数据使用持久化用户文件，不将完整历史挤入缓存键。两份轮换索引策略：读取活动索引及年度文件；新业务只写变化年份的独立版本文件，读回核对，未变化年份复用现有引用；写非活动索引，最后将小指针发布。取消或失败不改变现有引用。正常提交后只清理被覆盖的旧索引所引用、且没有任何现存索引引用的内部文件版本，不删除业务年度历史。损坏索引保守保留文件。写文件或发布失败不返回成功，原已提交文件仍可读取；不以最大时间戳或 revision 猜测提交结果。逻辑层当前仍重组全量历史进行引用与余额对账；按年减少写放大并允许分年备份，并非已实现懒加载或无限容量。实际微信手机的多年文件目录容量、内存、读写耗时及异常断电行为需真机验证。

首次无数据（无指针、无历史文件、无旧缓存）才生成两个孩子、十项示例任务和初始奖品。不将无效或未知 schemaVersion 的数据当成空数据库。旧无版本快照按兼容迁移补充缺失的抽奖配置/字段和版本、revision，保留原 ID、余额、记录、日期和库存，不覆盖已有字段。无法验证的数据停止业务读取并提示恢复，不能自动清空。指针缺失/非法而文件已存在时停止，不自动选择旧缓存或任意文件；缺失/非法指针及活动文件缺失已支持显式人工恢复：逐槽对账，预览槽号、revision、记录数并导出；家长选择有效备份后，先将原槽位可读字节保存至恢复前证据，再写未占用应急槽 2–9 并发布小指针。失败不改原槽，后续正常写入回归槽 0/1；保留应急文件，耗尽后拒绝恢复。候选可能为未提交文件，不能以最新时间或 revision 自动判断。可读的损坏 JSON 在明确备份恢复前会留存原始内容。

v1→v2 补齐任务的孩子范围、长期生效、每天重复及星期列表；无原任务快照时使用现有任务名称图标等推定并标 legacy=true；添加空纠错集合。原历史 ID、积分流水/余额、日期和抽奖不重算。旧版备份容器 version=1 保持兼容，内部数据迁移至 schemaVersion=2；未知将来版本拒绝覆盖。原 v2 整库文件在读取校验后自动转换为年度索引格式，不改变业务 schemaVersion、revision 或历史 ID。物理分区文件格式独立 version=1。后续升级同样需显式转换、验证及一次发布。新版本数据不得被旧版本降级读取或写回。历史事实/流水不因升级重新抽样或重新计算日期。

首次正常写入时会扫描无引用的年度文件。连续发布失败后，若仍可核验全部索引的引用关系，会回收被覆盖索引不再引用的旧年度文件。活动索引和所有可恢复候选引用的文件继续保留，损坏索引可能引用的文件暂缓回收。

## 4. 第一阶段备份与恢复

### 操作

首页底部「数据备份与恢复」：
1. 导出 JSON 备份：生成 UTF-8 文件，由家长主动选择微信分享目的地（建议自己可信的会话），保存到设备之外，之后才删除应用内临时文件。
2. 从备份文件恢复：从微信聊天选择文件，读取、校验、预览备份日期/孩子/记录数。明确确认后才替换整个家庭快照，禁止静默合并。
3. 分年 JSON 备份：用户准备同一批次后逐一保存家庭索引与所有年度文件；可分多次选择文件，全部同批次且校验值、集合数及累计/每日积分对账通过才确认恢复。缺文件、混批、重复冲突或年度内容不匹配均拒绝整库替换。
4. 导出上次恢复前副本：恢复前先保存原始本机数据副本；如果保存副本失败（如空间不足），不覆盖主数据。可再导出该副本并按标准流程恢复。损坏的旧副本不能作为有效业务备份导出。

### 文件契约

```json
{
  "format": "QMyToDo.Backup",
  "version": 1,
  "exportedAt": "2026-12-01T00:00:00.000Z",
  "data": {
    "schemaVersion": 2,
    "revision": 0,
    "familyId": "local-family-example",
    "familySettings": {},
    "children": [],
    "tasks": [],
    "completions": [],
    "corrections": [],
    "pointLedger": [],
    "prizes": [],
    "drawRecords": []
  }
}
```

以上为字段示意，不是可导入的有效空家庭。真实文件含全部数据，不是最近 20 条展示数据。读取校验格式/版本、必需字段、家庭归属、ID 唯一性、完成业务键、抽奖幂等键、记录与流水关联以及累计余额、每日余额/日期和每日抽奖次数对账；任何失败不替换主存储。恢复生成新的本机 storageGeneration，旧抽奖待处理标记不复用；当前孩子选择是独立 UI 偏好，首页会重新检查并刷新。

备份页显示全量业务数据 UTF-8 大小，达到单文件备份限制的 75% 提示分年备份；该大小不是设备实际免费空间，文件系统配额需真机测试。备份不是加密文件，不包含云账号或认证密钥；包含未成年人家庭资料，不应公开分享。备份由家长主动操作，不上传到 QMyToDo 云端；建议每周、换手机或清理微信之前导出。小程序本地文件、提交指针和恢复前副本都可能随清理/卸载丢失，不能代替外部备份。当前版本每个备份 JSON 文件上限为 32 MB（应用内存保护，不是微信文件配额）。多年数据可采用分年备份，整批总大小不限于单文件 32 MB；单年超过 32 MB 的更细分方案、极长历史重组内存仍待实际需求与真机验证。微信文件分享/聊天选取与实际存储上限需真机验证；空间不足时应先导出备份，不得自动删除历史流水。

### 分年备份文件契约

- 家庭索引：QMyToDo.AnnualBackupIndex v1，bundleId、exportedAt、header、counts、years（年份及内容校验值）。
- 年文件 QMyToDo.AnnualBackupYear v1 使用相同的 bundleId，按 year 和原 sequence 保存当年记录。旧版本缺少 `drawChanceGrants` 时按零条读取，原有年度文件及其校验值可继续使用。
- 赠送余额按每位孩子的已赠送总次数减去标记为 `payment: 'gift'` 的抽奖记录数计算。赠送抽奖的 `pointCost` 为 0，不生成积分流水。恢复时核对赠送、核销和积分，防止缺失或重复计算。
- 文件名 QMyToDo-<批次>-index.json、QMyToDo-<批次>-YYYY.json。单个年文件便于保存或阅读，但无完整家庭余额与其他年份，不能单独整库恢复。恢复必须同批次全部文件，对账后单事务发布。内容校验用于发现偶然损坏/混批，不是加密或签名。

## 5. 第二阶段 CloudBase 迁移

家长从「家长管理 → 存储模式」填入已部署的环境 ID，再主动选择迁移本机资料或连接已有云端家庭。保存环境 ID 只更新设备偏好，业务资料仍按当前模式读写。上线验收须使用 [CloudBase 测试环境](CLOUDBASE_TEST_SETUP.md) 核对权限、事务和切换结果。

### 数据映射

| 本机快照 | CloudBase 存储 | 处理 |
|---|---|---|
| 家庭 ID、设置、孩子、事项和奖品 | `qmytodo_v2_family_heads` | 可信 AppID 和 OPENID 派生云家庭 ID，保留家庭规则、昵称、头像、积分、日期、次数、事项范围和奖品库存 |
| 打卡、纠错、积分流水、抽奖和赠送机会记录 | `qmytodo_v2_history_pages` | 按数据集、历史类别和页号隔离，单页最多 128 条，保留原 ID、引用、追加顺序、快照、库存结果及请求 ID |
| 本机操作者 | 导入历史事件 | 标记 `local-import`，保存原 actorId/source，新记录的操作者由可信微信上下文派生 |
| 迁移状态及上传分片 | `qmytodo_v2_imports`、`qmytodo_v2_import_parts` | 按家长隔离，分片最多 48 KiB，导入最多 32 MiB。核验分片、校验值和积分后，由用户确认发布 |

历史页文档的 `_id` 由数据集、类别和页号派生。原孩子、事项及历史 ID 在家庭内保留，沿用它们之间的引用。打卡、抽奖和纠错同时提交变化的历史页与家庭索引。查询按索引版本读取历史页的可见前缀，与同期的余额和库存对应。

家庭索引可带首页摘要，和所属版本一次提交。摘要保存生成日、最新打卡日期、两位孩子当日有效完成事项和赠送抽奖余额。跨日且新日期晚于最新打卡日期时，当日完成事项为空，积分模式、事项适用范围和余额仍依当前业务日期计算。缺少摘要或日期无法由摘要判断时读取历史，下一次成功提交时生成摘要。备份与迁移的家庭快照格式沿用现有版本。

### 本机迁移到云端

1. 家长导出外部备份；选择当前家庭作为唯一迁移源。在本机进入只读迁移状态，记下 revision、源快照摘要/校验值；阻止新的写入。
2. 云端通过当前微信身份校验父母权限，创建未发布的迁移批次（migrationId）。不向客户端开放集合直接写权限。
3. 分批暂存快照，重试同一分片须与已上传内容相同。历史页先写到未发布数据集，家庭索引发布后才可见。
4. 汇总校验家庭、孩子、任务、完成记录、纠错、积分流水、奖品、抽奖记录数量、参考关系、幂等业务键、每个孩子余额/日期/次数、历史奖品快照和库存。再次核对本机 revision 与快照摘要。
5. 家长核对并确认后，家庭索引与迁移状态一起发布，本机写入来源切换为 CloudBaseRepository。发布前可取消并清理上传分片，本机恢复写入。发布结果不明确时保留只读状态，用同一迁移记录重试。
6. 切换后旧本机数据只读，可用本地备份区导出。已有云端家庭时，可用同一微信账号在其他设备主动连接，本机原有资料留作副本。连接时不会合并本机资料。

### 从云端切回离线

1. 家长确认后写入 `returning` 标记。客户端调用 `exportManifest` 获取家庭索引和版本，再用 `exportPage` 分页下载各类历史，包括抽奖及赠送机会记录。
2. 客户端核验家庭、记录数、引用和积分，再用 `finishExport` 确认数据版本。下载期间云端版本发生变化时，提示重试，当前设备保持切换状态。
3. 本机先保留切换前的快照为恢复前副本，再发布已校验的云端快照。成功后清除切换标记，当前设备开始使用本机资料。写入前可取消，写入后如遇中断，重新进入可直接完成切换。
4. 其他设备仍可使用云端家庭。切回离线后产生的资料留在当前设备，后来重新连接同一个云端家庭时不会自动合并。

### 从云端导出备份

家长在 CloudBase 模式下可导出单文件 JSON 或准备分年备份。客户端沿用同一套分页下载及版本校验。下载期间遇到云端版本变化会提示重试。导出期间继续使用云端家庭，本机资料保持原状态。

两个备份格式均可用现有入口恢复到离线设备。文件名带 `QMyToDo-cloud-` 前缀，分年备份须保存同一批次的家庭索引与全部年度文件。备份通过微信文件分享交给家长保存。

真实环境权限、事务、文件分享和长历史性能仍待验证。孩子身份绑定和生产回滚流程仍在待办。早期独立云函数保留用于预研。 [CloudBase 测试环境](CLOUDBASE_TEST_SETUP.md)
