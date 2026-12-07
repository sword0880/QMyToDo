# CloudBase 第二阶段测试环境

使用与当前小程序 AppID `wxdec92abf122964ba` 关联、可访问文档型数据库的测试环境。测试环境 ID 尚未配置，`familyGateway` 未在真实测试环境验收。仓库默认使用本机存储。

## 部署测试入口

1. 在测试环境创建 `qmytodo_v2_family_heads`、`qmytodo_v2_history_pages`、`qmytodo_v2_imports`、`qmytodo_v2_import_parts` 四个集合。使用传统模式时，为每个集合选择「仅管理员可读写」。客户端经云函数访问；PG 环境需要确认等效的权限和事务行为。 [CloudBase 集合权限](https://docs.cloudbase.net/database/data-permission)
2. 为 `qmytodo_v2_history_pages` 建升序联合索引 `(datasetId, kind, page)`，为 `qmytodo_v2_import_parts` 建升序联合索引 `(migrationId, index)`。家长记录、迁移作业和页文档使用确定性的 `_id` 访问。
3. 在代码根目录运行 `node scripts/stage-cloudbase.js`，把需要共享的业务模块生成到 `cloudfunctions/familyGateway/runtime/`。用微信开发者工具上传 `familyGateway`，选择 Node.js 18 或更高版本，安装 `package.json` 中的依赖，确认上传目录包含生成的 `runtime/`。函数环境变量 `QMYTODO_CLOUD_APP_ID` 填写测试小程序 AppID。历史导入需要留足函数执行超时，首次部署用小数据核对，再测长历史。 [微信小程序云函数部署](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)
4. 在验收设备打开「家长管理 → 存储模式」并保存已部署的环境 ID。测试构建可通过 `cloudEnvironmentId` 预填。保存 ID 后设备仍使用本机资料，家长确认迁移或连接后才启用 CloudBase。切换进行中及使用云端期间，环境 ID 锁定。

## 验收顺序

1. 在测试手机建两位孩子的样例数据，导出本地备份。只保存环境 ID 时，确认首页仍能断网打卡。接着选择「迁移本机家庭到 CloudBase」，逐项对比事项、奖品、历史记录和孩子积分。尝试打卡，确认迁移期间本机只读。
2. 分别中断上传和发布响应，恢复后续做。在发布以前取消迁移，确认本机可继续写入。发布请求结果不明确时，重试发布以核对结果，期间本机保持只读。
3. 确认切换后，用同一微信账号在另一台测试手机选择「连接已有云端家庭」。在一台设备打卡，在另一台重新加载，核对余额和记录。改用另一微信账号验证访问隔离。云端设备断网时，验证业务请求提示重试并保持 CloudBase 模式。
4. 用并发或重复请求验证打卡、抽奖和纠错，模拟写入失败并核对事务回滚。补测大历史迁移、真机性能和集合客户端直读写拒绝。
5. 在一台设备选择「切换到离线模式」。模拟下载期间云端版本变化，验证可重试下载，并在本机提交前测试取消。模拟本机保存后中断，验证重新进入可以继续完成切换。
6. 完成离线切换后，对账孩子档案、事项、打卡、纠错、积分、抽奖和库存。断网打卡并重启，确认新记录留在本机，另一台设备仍使用原云端家庭。核对切换前的本机副本可导出。离线记录与云端资料的合并需另行处理。
7. 更新 `familyGateway` 后，核对已有云端家庭可直接赠送抽奖机会，现有集合和索引可复用。分别验证赠送重试、并发争用最后一次机会和库存耗尽。迁移含赠送记录的本机资料时，核对迁移结果的赠送条数及切回离线后的余额。

当前云端操作面向家长账号。云端模式下备份区导出本机副本。孩子绑定、独立云端备份文件和生产环境回滚仍待实现。第二阶段验收使用 `familyGateway`，包含切回离线所需的 `exportManifest`、`exportPage` 和 `finishExport` 操作。
