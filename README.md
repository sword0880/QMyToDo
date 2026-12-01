# QMyToDo

面向家庭的微信小程序：每日任务、积分奖励、神秘宝箱和幸运转盘。首版由家长在自己的手机上管理两个孩子，不需要服务器或云数据库。

## 第一阶段：本地存储

- 双孩子独立档案、8 个本地 Q 版头像、家长代打卡、事项配置、累计/每日积分模式设置（次日生效）。
- 家长冲正与调整、任务/流水/抽奖/纠错完整分页历史；旧 v1 快照和备份自动迁移到 v2。
- 奖品管理、排序、库存/权重、抽奖规则、宝箱/转盘、跳过动画。
- 打卡及抽奖在单设备内以一次逻辑提交保存相关记录和余额（双槽文件 + 小指针），支持幂等重试。
- 通过统一 Repository 契约访问业务数据；旧缓存键自动迁移到持久化用户文件，升级不清空；不受单个缓存键 1 MB 限制。
- 首页「数据备份与恢复」可导出全量 JSON、从微信聊天中的备份文件恢复、导出上次恢复前副本。换机/清理微信前需自行保存备份。文件包含家庭信息，不加密。

## 开发预览

1. 使用微信开发者工具导入仓库目录，项目类型选「小程序」（不是「多端应用」）。
2. project.config.json 使用 touristappid 占位，便于本地预览；发布需要真实 AppID。
3. miniprogram/config/index.js 的 storageProvider 固定为 local；本阶段不启用 CloudBase。
4. 首次启动生成两个孩子及十项默认任务。旧本机业务数据自动兼容迁移，只使用提交指针指向的快照。
5. npm test 与 npm run check 执行自动测试与全部 JS 语法检查；也可直接运行 node --test tests/*.test.js 和 node scripts/check.js。

## 文档

- [产品需求 V1.6](docs/PRODUCT_REQUIREMENTS.md)
- [产品及 UI 设计](docs/PRODUCT_DESIGN.md)
- [技术架构](docs/ARCHITECTURE.md)
- [Repository、备份与 CloudBase 迁移契约](docs/STORAGE_ARCHITECTURE.md)
- [当前实施计划](docs/IMPLEMENTATION_PLAN.md)
- [问题与未完成事项](docs/ISSUES.md)

## 第二阶段：CloudBase

当前保留 cloudfunctions 预研与模拟事务测试，但没有云适配器运行路径。只有在云端身份、权限、事务、版本化备份迁移、ID 映射、对账以及正式切换验收后才增加 CloudBaseRepository。不提供简单的云开关或本地/云端双写。

## 第一阶段尚未完成

核心业务代码已实现，剩余为微信开发者工具真实编译、正式 AppID、安卓/iOS 真机验收（特别是长期文件容量、性能、备份文件导出/异机恢复和指针异常恢复）；家庭时区继续固定 Asia/Shanghai，可选家长 PIN 与多端应用不纳入本轮。详见实施计划及问题清单。
