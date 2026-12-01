# QMyToDo

面向家庭的微信小程序：每日事项、积分奖励与趣味抽奖。首版支持两个孩子，每个孩子可独立设置打卡操作模式。

## 已确认需求

- 首版支持两个孩子，孩子头像可更换。
- 每个孩子可设置家长代打卡（默认）、孩子自主打卡、双方均可打卡。
- 孩子没有手机也能完整使用；家长在自己的手机上为孩子打卡。
- 孩子以后有手机时，经家长授权后可自主打卡。
- 每项任务 +1 分；累计满 10 分或每日满 7 分两种积分模式。
- 神秘宝箱和幸运大转盘两种抽奖形式，家长可配置。

## 产品与工程文档

- [产品需求说明书 V1.4](docs/PRODUCT_REQUIREMENTS.md)
- [产品与 UI 交互设计 V1.4](docs/PRODUCT_DESIGN.md)
- [技术架构说明](docs/ARCHITECTURE.md)
- [实施计划](docs/IMPLEMENTATION_PLAN.md)
- [问题与待办](docs/ISSUES.md)

## 本地预览

1. 使用微信开发者工具导入仓库根目录。
2. project.config.json 使用 touristappid 占位值，仅供本地预览，不可直接上传发布。
3. 默认 miniprogram/config/index.js 中 useCloud=false，启动本地演示模式，数据只保存在当前设备。
4. 本地演示支持两个孩子切换、头像/昵称/打卡模式设置、家长代打卡、积分进度、奖品管理、神秘宝箱/幸运转盘和抽奖记录。演示数据只写入当前设备，不代表多设备并发事务。

## CloudBase 联调

1. 准备真实微信小程序 AppID，并在微信开发者工具项目配置中替换 touristappid。
2. 创建 CloudBase 环境，将 AppID 关联到该环境。
3. 在 miniprogram/config/index.js 中填写 cloudEnvId 并设置 useCloud=true。
4. 分别上传并部署 cloudfunctions 下的 bootstrap、getDashboard、checkInTask、updateChildProfile、getRewards、managePrizes、drawPrize。
5. 配置数据库权限：客户端不得直接写入家庭、孩子、完成记录、积分流水、奖品和抽奖记录；业务写入通过云函数执行。
6. 首次由家长打开小程序时，bootstrap 会创建家庭、两个孩子、十项默认任务、默认奖品和抽奖规则。

## 开发与测试

- npm test：运行抽奖/积分领域规则测试，以及使用事务模拟器验证幂等、并发余额竞争、库存竞争和失败回滚。
- npm run check：检查主要 JavaScript 文件语法。
- GitHub Actions 在 push / pull request 时执行上述检查。

当前已实现双孩子档案、头像、家长代打卡、奖品管理、抽奖记录、神秘宝箱/幸运转盘、抽奖规则配置，以及 CloudBase 抽奖事务代码。真实 CloudBase 环境部署、微信开发者工具编译和真机并发验证仍待完成；孩子身份绑定、孩子自主打卡端到端、任务模板管理和完整积分模式设置 UI 仍在后续阶段。
