# QMyToDo

面向家庭的微信小程序：每日任务、积分成长和趣味奖励。

## V1 已确认方向

**第一版只保存在家长自己的手机上。**

- 微信原生小程序，使用微信本地存储。
- 不自建后台、不使用 CloudBase、不接云数据库。
- 不做登录、多设备同步或独立后台管理网站。
- 家长在自己的手机上管理两个孩子并为孩子打卡。
- 两个孩子分别拥有昵称、头像、任务完成记录和积分。
- 支持任务新增、编辑、停用和排序；每项有效任务完成 +1 分。
- 支持累计满 10 分、每日满 7 分两种积分模式。
- 支持本地 JSON 备份导出和从微信聊天文件恢复。

## 保留扩展能力

页面通过 Service 执行业务操作，Service 只依赖 Repository 契约。V1 使用 LocalRepository；未来需要云端同步时，再增加 CloudRepository 适配器，不让页面直接依赖微信本地存储或云数据库 API。

## 项目文档

- [产品需求说明书](docs/PRODUCT_REQUIREMENTS.md)
- [产品与 UI 交互设计](docs/PRODUCT_DESIGN.md)
- [技术架构说明](docs/ARCHITECTURE.md)
- [实施计划](docs/IMPLEMENTATION_PLAN.md)
- [问题与待办](docs/ISSUES.md)

## 本地开发

1. 安装 Node.js 20 或更高版本。
2. 使用微信开发者工具导入仓库根目录。
3. `project.config.json` 中的 touristappid 仅用于本地预览；正式发布需替换为自己的 AppID。
4. V1 不需要创建 CloudBase 环境，也不需要部署云函数。
5. 数据保存在当前设备。卸载、清理数据或更换手机前，先导出 JSON 备份，并保存到安全位置。

## 测试

- `npm test`：运行 Node.js 业务与数据层测试。
- `npm run check`：执行 JavaScript 语法检查。
- GitHub Actions 在 push / pull request 时执行上述检查。

## 未来版本

云端存储、微信身份、孩子自主打卡、多设备同步和后台管理均属于 V2，不作为 V1 的依赖或发布阻塞项。
