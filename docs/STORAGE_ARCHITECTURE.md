# QMyToDo 存储架构、备份和迁移契约

> 版本：1.2 | 生效：2026-12-01
> 第一阶段：正式本地存储；第二阶段：CloudBase（仅规划，未接入）。

## 1. 边界与唯一事实源

页面仅使用 services/api.js，不接触业务存储键或云数据库。技术边界：

页面 → API facade → Repository contract → LocalRepository → local-operations + local-state → wx-file-driver → 微信本地用户文件 + 提交指针。

- 第一阶段唯一事实源是提交指针指向的当前微信小程序本机家庭快照。无后台、无云数据库、无网络依赖、无自动同步。
- config/index.js 的 storageProvider 固定为 local；不支持 cloudbase 值，不允许失败后自动切换数据源。
- repositories/index.js 是唯一装配入口；未来实现 CloudBaseRepository 时只改变适配器装配及迁移流程，页面业务调用保持不变。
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
| managePrizes | { childId, action, ...fields } | list: prizes + familySettings；save: prize；delete: deleted；settings: familySettings | list 只读；save/delete/settings 原子更新 |
| drawPrize | { childId, requestId } | { alreadyDrawn, record, pointsAfter } | 余额、负向流水、抽奖记录、库存、次数同一事务 |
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
| 年度历史文件 | qmytodo-main-year-YYYY-版本号.json；按 businessDate 年份保存 completions、corrections、pointLedger、drawRecords。每条事实记录含原数组 sequence，重组保持提交顺序；正常每年只使用已发布引用版本，旧索引仍引用的上一版本保留以供恢复 |
| 旧缓存键 | qmytodo.demo.v1，仅首次兼容迁移，迁移后只读保留为旧证据，不再作为事实源 |
| 快照版本 | schemaVersion=2；revision 从 0 开始，每次成功的业务变更加 1；v1 自动兼容升级 |
| 家庭 | familyId（旧 demo-family 保留；新家庭生成本机 ID）、familySettings |
| 孩子与任务 | children、tasks |
| 事实记录 | completions（任务快照）、corrections（冲正/调整）、pointLedger、drawRecords |
| 奖品 | prizes，保留软删除记录与历史中奖快照 |
| 恢复前副本 | qmytodo-pre-restore-0.json / -1.json 独立索引与 pre-restore-year-YYYY 版本文件（可验证快照）；异常原始证据按独立副本保存；指针 qmytodo.file-manifest.v1.pre-restore |

腾讯云公开的缓存 API 文档给出的单个缓存键容量为 1 MB、总容量 10 MB（https://intl.cloud.tencent.com/zh/document/product/1219/57698）。正式数据使用持久化用户文件，不将完整历史挤入缓存键。两份轮换索引策略：读取活动索引及年度文件；新业务只写变化年份的独立版本文件，读回核对，未变化年份复用现有引用；写非活动索引，最后将小指针发布。取消或失败不改变现有引用。正常提交后只清理被覆盖的旧索引所引用、且没有任何现存索引引用的内部文件版本，不删除业务年度历史。损坏索引保守保留文件。写文件或发布失败不返回成功，原已提交文件仍可读取；不以最大时间戳或 revision 猜测提交结果。逻辑层当前仍重组全量历史进行引用与余额对账；按年减少写放大并允许分年备份，并非已实现懒加载或无限容量。实际微信手机的多年文件目录容量、内存、读写耗时及异常断电行为需真机验证。

首次无数据（无指针、无历史文件、无旧缓存）才生成两个孩子、十项示例任务和初始奖品。不将无效或未知 schemaVersion 的数据当成空数据库。旧无版本快照按兼容迁移补充缺失的抽奖配置/字段和版本、revision，保留原 ID、余额、记录、日期和库存，不覆盖已有字段。无法验证的数据停止业务读取并提示恢复，不能自动清空。指针缺失/非法而文件已存在时停止，不自动选择旧缓存或任意文件；缺失/非法指针及活动文件缺失已支持显式人工恢复：逐槽对账，预览槽号、revision、记录数并导出；家长选择有效备份后，先将原槽位可读字节保存至恢复前证据，再写未占用应急槽 2–9 并发布小指针。失败不改原槽，后续正常写入回归槽 0/1；保留应急文件，耗尽后拒绝恢复。候选可能为未提交文件，不能以最新时间或 revision 自动判断。可读的损坏 JSON 在明确备份恢复前会留存原始内容。

v1→v2 补齐任务的孩子范围、长期生效、每天重复及星期列表；无原任务快照时使用现有任务名称图标等推定并标 legacy=true；添加空纠错集合。原历史 ID、积分流水/余额、日期和抽奖不重算。旧版备份容器 version=1 保持兼容，内部数据迁移至 schemaVersion=2；未知将来版本拒绝覆盖。原 v2 整库文件在读取校验后自动转换为年度索引格式，不改变业务 schemaVersion、revision 或历史 ID。物理分区文件格式独立 version=1。后续升级同样需显式转换、验证及一次发布。新版本数据不得被旧版本降级读取或写回。历史事实/流水不因升级重新抽样或重新计算日期。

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
- 年文件：QMyToDo.AnnualBackupYear v1，同 bundleId、year、part（按原 sequence 保存四种事实）。
- 文件名 QMyToDo-<批次>-index.json、QMyToDo-<批次>-YYYY.json。单个年文件便于保存或阅读，但无完整家庭余额与其他年份，不能单独整库恢复。恢复必须同批次全部文件，对账后单事务发布。内容校验用于发现偶然损坏/混批，不是加密或签名。

## 5. 第二阶段 CloudBase 迁移（尚未实现）

迁移仅在家长主动确认并完成真实 AppID、环境、权限和云端适配器测试后开放。不能仅改配置即连接云端。

### 数据映射

| 本机快照 | CloudBase 集合 | 处理 |
|---|---|---|
| familyId | families | 服务器创建家庭、绑定当前可信 OPENID，并保存来源家庭与迁移批次映射 |
| familySettings | family_settings | 原值、时区、规则迁移 |
| children | children | 映射 familyId/childId；保留昵称、头像、余额、日期、次数 |
| tasks | task_templates | 映射 taskId，保留启停/排序/适用范围、生效日期、每周规则和软删除状态 |
| completions | daily_completions | 保存原 completionId/映射、taskSnapshot；每孩子/任务/日期只有一条有效完成，已冲正尝试仍留存 |
| corrections | corrections | 保存 correctionId、kind、原完成 ID 映射、原因、日期、delta 与 requestId；与流水一一对应，按原顺序对账 |
| pointLedger | point_ledger | 保留 delta、时间、sourceType，映射 sourceId 与 record ID |
| prizes | prizes | 映射 prizeId，保留库存、权重、启停、删除状态 |
| drawRecords | draw_records | 保存原 drawId/新 ID 映射、requestId、结果快照；按映射后孩子 + requestId 唯一 |
| 本机操作者 | 记录原 actorId/source | 标记旧历史为本机导入，不伪造 OPENID；新操作由可信身份生成 |

旧 familyId/childId/taskId 可能在其他设备重复；迁移必须采用账户/云家庭隔离与确定性 ID 映射。CloudBase 文档 _id 不直接假设等于本机 ID：现有云函数的完成 ID/抽奖 hash 算法需与迁移映射、重试键和引用一致。迁移时不得重新扣分、抽奖、发奖或重置库存。

### 切换流程与回滚

1. 家长导出外部备份；选择当前家庭作为唯一迁移源。在本机进入只读迁移状态，记下 revision、源快照摘要/校验值；阻止新的写入。
2. 云端通过当前微信身份校验父母权限，创建未发布的迁移批次（migrationId）。不向客户端开放集合直接写权限。
3. 分批写入 staging 或未发布家庭；各批次记录确定性映射与导入幂等键，重试/断点恢复不得重复新增。超云事务限制的数据分批处理，不宣称整个大快照由单个云事务提交。
4. 汇总校验家庭、孩子、任务、完成记录、纠错、积分流水、奖品、抽奖记录数量、参考关系、幂等业务键、每个孩子余额/日期/次数、历史奖品快照和库存。再次核对本机 revision 与快照摘要。
5. 校验全部通过才原子发布家庭/迁移清单，并由家长确认切换 CloudBaseRepository；本机旧数据只读留存，避免双写。失败或取消：云端未发布，不切换，本机维持唯一事实源。
6. 一旦产生新云端写入，不能自动回退到旧本机快照（否则丢数据或重复扣分）；须云端导出、新备份和明确回滚方案。迁移期间禁止向已有活跃云家庭自动合并。

第二阶段还必须完成：正式云适配器契约测试、真实环境事务/权限/跨设备验收、孩子身份绑定和换机流程。现有 cloudfunctions 是技术预研代码，不在第一阶段运行路径。
