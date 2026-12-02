# QMyToDo 技术架构说明

> 版本：0.7 | 更新：2026-12-02
> 第一阶段核心业务、事项、模式、纠错、历史、Repository 与异常恢复均已实现代码闭环；微信真机验收待完成。CloudBase 是第二阶段。

## 1. 技术选型

- 微信原生小程序：WXML、WXSS、JavaScript；project.config.json compileType=miniprogram（开发者工具普通小程序，非多端应用）。
- 第一阶段：单设备正式本地文件存储（wx.env.USER_DATA_PATH 主索引双槽 + 年度 JSON 历史分区 + 微信缓存小型提交指针）；不接后台或云数据库。
- 第一阶段使用内置头像；孩子没有手机时由家长统一管理。
- 第二阶段使用 CloudBase 文档数据库和 `familyGateway` 云函数。默认配置使用本机资料，云端测试待环境部署。

## 2. 代码分层

| 层 | 位置 | 职责 |
|---|---|---|
| 页面 | miniprogram/pages | UI、交互、展示，不直接写业务数据 |
| API | miniprogram/services/api.js | 页面统一入口，抽奖请求/返回校验 |
| 接口 | miniprogram/services/repositories/contract.js | 可插拔 Repository 操作契约 |
| 装配 | miniprogram/services/repositories/index.js | 默认本机 Repository，经确认切换后，按绑定的环境和家庭调用云端 Repository |
| 本地适配器 | local-repository.js、local-operations.js、family-operations.js | 查询、业务命令、事项、模式、冲正、历史、幂等和业务规则 |
| 本地事务/版本 | local-state.js、initial-state.js、wx-file-driver.js、year-partition.js | 主索引双槽、按业务年份历史文件、序列与校验、旧整库快照迁移、恢复 |
| 领域 | miniprogram/domain | 纯规则；shared/domain 兼容测试入口，避免打包越根引用 |
| 备份与存储设置 | services/local-backup.js、pages/data-backup | 设备存储模式设置、全量/分年本机备份、v1 容器与 v2 快照兼容、导入批次校验、容量提示及候选恢复 |
| 家长验证 | services/parent-pin.js、services/parent-page.js | 设备缓存保存带随机盐的 bcrypt 校验值和限次状态，管理页面验证后加载业务数据，凭当前 PIN 或恢复码管理凭据 |
| 打卡语音 | services/encouragement.js、assets/encouragement | 16 条随包 WAV。新增打卡后排除上次话术再随机选一句，文字和语音使用同一条话术，每段音频使用独立播放路径以避免缓存串句 |
| 第二阶段 | cloudfunctions/familyGateway、repositories/cloudbase-*.js | 云端事务、家长隔离、分片迁移、同账号设备连接、分页下载和切回离线 |
| 文档 | docs | 需求、设计、架构、实施、问题清单 |

详细接口参数、返回值、版本、备份格式和 CloudBase 数据映射、切换/回滚机制见 [存储架构契约](STORAGE_ARCHITECTURE.md)。

## 3. 业务一致性与权限

首版固定本机家长操作者；不提供跨设备身份绑定或安全隔离。两个孩子按 childId 独立记账和读取。parent_only 默认；both 保留家长功能和未来授权字段，child_only 需要第二阶段身份绑定后才可使用。当前不把客户端 actorId/actorType 作为可信身份。

- 打卡：按 childId + taskId + businessDate 最多一个有效完成；请求 ID 防重，冲正后重新打卡产生新尝试 ID。同一次提交写任务快照、完成记录、+1 流水和孩子余额；命令校验孩子范围、生效日、星期及启停。
- 纠错：只追加 corrections 与关联流水，不删原事实；余额不足拒绝，无自动撤回奖品。历史冲正与当日调整按统一余额规则对账。完整历史通过 Repository 按孩子、类别、日期分页读取。
- 可选家长 PIN 提供小程序界面操作保护。连续 5 次有效格式的凭据错误暂停验证 1 分钟。认证凭据独立于家庭快照及备份，恢复家庭数据时保留当前设备上的 PIN。
- 清除本机全部家庭资料需要再次验证当前家长 PIN。先校验默认快照，再以带清理标记的主指针提交。提交后清理旧快照、年度文件、本机恢复副本、遗留缓存和暂存的导出文件。中断之后继续清理，期间停止开放旧资料和恢复候选。
- 抽奖：按 childId + requestId 防重，重试返回原记录，原子更新积分、负向流水、库存、抽奖记录和余额/每日次数。奖品软删除保留历史快照。
- 抽奖规则：累计默认 10 分，每日默认 7 分、每日 1 次，可配置消耗和次数；积分模式 UI 已实现，切换次日零点生效并保留累计未消费余额。宝箱和转盘仅展示已经持久化的中奖结果。
- 本地 JS 同步读/改/验/提交，写入变化年份的独立版本文件及非活动主索引并核对内容，最后一次小指针写入发布；未变化年份直接复用，提交前旧索引及其年度文件不变，异常不返回成功。这不等同于云端事务/断电恢复。客户端抽奖同步锁和待处理 requestId 保护快速连点和返回结果前重启；备份恢复后隔离旧待处理键。
- 固定家庭时区 Asia/Shanghai；本机时间决定日期，历史日期不重算。服务器可信时间需第二阶段。
- 版本化数据与备份在加载、导入时校验，格式异常不静默初始化覆盖旧数据；指针缺失/非法或活动文件缺失时，从已校验的外部备份或候选由家长明确恢复，先保存候选字节证据、写独立应急槽再发布。备份额外对账累计/每日积分、日期与每日抽奖次数。

## 4. 配置与运行

- `storageProvider: 'local'` 为启动配置。`cloudEnvironmentId` 可预填环境，家长可在设备上保存环境 ID。业务路由根据设备的切换标记选择 Repository，CloudBase 调用失败时保持当前模式。
- project.config.json 已填写小程序 AppID，需在开发者工具确认账号权限与预览。
- 真实文件目录容量、多年分区重组及读写内存、提交指针/年度文件异常、微信多文件分享与选择能力、退出重启、清理/换机恢复、转盘动画等仍需微信开发者工具和手机验收。
- 不将真实服务密钥、认证凭据放入 Git。

## 5. 第二阶段设计边界

CloudBaseRepository 实现同一业务操作契约。云函数从微信上下文核验 AppID 与 OPENID，按家长隔离数据，并沿用现有业务规则和服务端业务日期。写操作用事务同时更新家庭索引与变化的历史页，发生版本冲突时重新读取余额、库存与请求记录。模拟测试覆盖并发及回滚。

家庭快照经备份、只读锁、分片导入和对账后，由家长确认发布。源历史的操作者保留为导入元数据。同一微信账号可在另一设备主动连接。切回离线时，客户端暂停该设备的业务操作，分页下载并复核同一云端版本，提交本机后恢复业务。当前重点是真实环境验收、孩子绑定和独立云端备份文件。 [迁移契约](STORAGE_ARCHITECTURE.md#5-第二阶段-cloudbase-迁移)
