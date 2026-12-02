# CloudBase 第二阶段测试环境

使用与 `wxdec92abf122964ba` 关联的、可访问文档型数据库的测试环境。当前仓库没有环境 ID，默认仍使用本机存储。

## 部署测试入口

1. 在测试环境创建 `qmytodo_v2_family_heads`、`qmytodo_v2_history_pages`、`qmytodo_v2_imports`、`qmytodo_v2_import_parts` 四个集合。使用传统模式时，为每个集合选择「仅管理员可读写」。客户端经云函数访问；PG 环境需要确认等效的权限和事务行为。 [CloudBase 集合权限](https://docs.cloudbase.net/database/data-permission)
2. 为 `qmytodo_v2_history_pages` 建升序联合索引 `(datasetId, kind, page)`，为 `qmytodo_v2_import_parts` 建升序联合索引 `(migrationId, index)`。家长记录、迁移作业和页文档使用确定性的 `_id` 访问。
3. 在代码根目录运行 `node scripts/stage-cloudbase.js`，把需要共享的业务模块生成到 `cloudfunctions/familyGateway/runtime/`。用微信开发者工具上传 `familyGateway`，选择 Node.js 18 或更高版本，安装 `package.json` 中的依赖，确认上传目录包含生成的 `runtime/`。函数环境变量 `QMYTODO_CLOUD_APP_ID` 填写测试小程序 AppID。历史导入需要留足函数执行超时，首次部署用小数据核对，再测长历史。 [微信小程序云函数部署](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)
4. 仅在用于验收的项目配置 `miniprogram/config/index.js` 的 `cloudEnvironmentId`。填写环境 ID 后，「数据备份与恢复」会出现「云端迁移」，原数据仍保存在本机，直到家长确认切换。

## 验收顺序

1. 在测试手机建两位孩子的样例数据，导出本地备份。用备份页开始迁移，逐项对比事项、奖品、历史记录和孩子积分。对账前后尝试打卡，确认迁移期间本机只读。
2. 分别中断上传和发布响应，恢复后续做。在发布以前取消迁移，确认本机可继续写入。发布请求结果不明确时，重试发布以核对结果，期间本机保持只读。
3. 确认切换后，通过同一微信账号在另一台测试手机选择「连接已有云端家庭」。在一台设备打卡，在另一台重新加载，核对余额和记录。改用另一微信账号并尝试访问第一台设备的家庭，确认无法越权。
4. 用并发或重复请求验证打卡、抽奖和纠错，模拟写入失败并核对事务回滚。补测大历史迁移、真机性能和集合客户端直读写拒绝。

当前云端操作面向家长账号。一台新设备需要主动连接，切换前的本机资料可导出为旧备份。孩子绑定、云端备份导出和生产回滚流程仍待实现与验收。早期独立云函数保留作预研，第二阶段测试使用 `familyGateway`。
