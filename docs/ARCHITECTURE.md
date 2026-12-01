# QMyToDo 技术架构说明

> 版本：0.3  
> 状态：奖品与抽奖代码已实现；真实云环境待部署和验收

## 1. 技术选型

- 微信原生小程序：WXML、WXSS、JavaScript。
- CloudBase 云函数：承载身份解析、权限校验和业务写入。
- CloudBase 文档型数据库：家庭、孩子、任务、完成记录、积分流水、奖品和抽奖记录。
- 内置头像资源：首版不依赖用户上传文件。
- 本地演示模式：在缺少 AppID/CloudBase 环境时可预览 UI 和本地流程，不作为多设备生产模式。

参考官方文档：
- 小程序调用云函数及 OPENID 上下文：https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram
- 数据库事务：https://docs.cloudbase.net/database/transaction

## 2. 目录边界

- miniprogram/pages：页面和交互，不直接写数据库。
- miniprogram/services：统一 API 调用和演示数据适配。
- miniprogram/config：本地环境配置，不存放密钥。
- cloudfunctions：服务端业务函数。
- shared/domain：纯业务规则，便于 Node.js 单元测试；小程序本地演示适配器复用该领域规则。
- CloudBase 云函数各自独立部署，抽奖/看板所需领域逻辑内置在函数目录，避免部署单个函数时引用云函数目录之外的文件。
- docs：需求、设计、架构、实施计划和问题清单。

## 3. 身份与权限

云函数从 cloud.getWXContext() 取得 OPENID，不信任客户端提交的 actorId 或 actorType。
- 家长：families.ownerOpenId 与 OPENID 匹配。
- 孩子：child_bindings 中存在有效 OPENID-childId 绑定。
- parent_only：只允许家长普通打卡。
- child_only：只允许绑定孩子身份普通打卡。
- both：家长和绑定孩子身份均可普通打卡。
- 管理纠错是独立的家长管理操作，不走普通打卡权限。

首版默认 parent_only。孩子身份绑定流程未在首批代码中开放；在绑定实现前，child_only 不能被视为可用的生产模式。

## 4. 任务打卡一致性

- 服务端根据家庭时区计算 businessDate。
- 完成记录使用 childId + taskId + businessDate 形成确定性业务键。
- 在服务端数据库事务中校验家庭/孩子/任务/操作者权限。
- 同一事务创建 daily_completions、point_ledger，并更新孩子积分汇总。
- 家长与孩子并发请求发生事务冲突时，重试后读取已存在完成记录，返回 alreadyCompleted，不再加分。
- 积分流水是审计事实源；children 中的余额是事务维护的汇总值。

## 4.1 奖品与抽奖一致性
- getRewards：校验当前微信身份对孩子档案的访问权，读取奖品池、当前积分、抽奖资格和最近 20 条抽奖记录。
- managePrizes：仅家庭 ownerOpenId 可新增、编辑、停用/软删除奖品，以及修改抽奖展示形式和消费规则。
- drawPrize：服务端根据 family_settings.drawStyle 选择展示形式；客户端不能传入或决定中奖奖品。
- 抽奖资格默认值：累计模式每次 10 分；每日模式每次 7 分、默认每天 1 次。上述数值保存在 family_settings 中，可由家长配置。
- draw_records 的文档 ID 为 draw_ + hash(childId + ':' + requestId)；同一请求重试会命中原记录。
- point_ledger 为每次抽奖写入一笔负数流水，ledgerId 由 drawId 确定性生成。
- 单次抽奖事务内完成：读取孩子/家庭/设置/幂等记录/候选奖品；校验身份、积分和次数；选择奖品；扣减有限库存；写 draw_records；写 point_ledger；更新 children 的余额和每日抽奖次数。
- 任何一步抛出异常都会使 CloudBase runTransaction 回滚，不会出现“扣分但无中奖记录”或“有中奖记录但未扣分”。
- CloudBase 事务不支持 where 查询：奖品候选 ID 在事务外查询；事务内通过 doc 并发读取候选奖品并再次校验库存/启用状态，最终只更新被选中的奖品文档。
- 并发抽奖会争用同一孩子余额文档和/或奖品库存文档；写冲突由 runTransaction 重试。重试时重新读取余额和库存，再决定是否允许抽奖。
- 同 requestId 的重复请求返回原记录；不同 requestId 是不同抽奖意图，只有剩余积分、每日次数和库存允许时才能再次成功。
- 客户端为每次抽奖生成并持久化 requestId；只有收到 childId/requestId 匹配的持久化中奖记录后才清除。弱网超时或应用重启时，重试复用同一 requestId；加载最近 20 条记录时若发现待恢复请求，先恢复结果再清理本地待处理标记。
- 幸运转盘按同一份可抽奖奖品列表和权重生成扇区；服务端返回 prizeId/wheelIndex，前端按 prizeId 计算停止角度，动画展示与已提交的中奖结果一致，不在客户端重新抽样。
- CloudBase 事务内只执行 doc 级读写；奖品候选查询在事务外完成，候选文档在事务内重新读取。事务回调不调用外部服务，需控制读写数量以满足 CloudBase 单事务 10 秒限制。
- 本地演示模式将积分、积分流水、奖品库存和抽奖记录在一次 wx.setStorageSync 中保存；这只保证单设备演示写入，不提供多设备分布式事务。

## 5. 数据隔离

所有孩子级业务记录必须包含 childId。家长可访问所属家庭两个孩子；孩子身份只能访问绑定的一个 childId。客户端切换孩子只是请求上下文，不构成授权依据。

## 6. 配置与环境

- project.config.json 使用 touristappid 占位，仅供开发工具预览。
- CloudBase 环境 ID 留空时启用本地演示模式。
- 正式接入前需提供真实小程序 AppID、创建 CloudBase 环境、关联 AppID、部署云函数并配置数据库权限。
- 不将 AppSecret、服务密钥或真实环境凭据提交到 Git。

## 7. 当前代码结构

- miniprogram/pages/home：家庭首页、两个孩子切换、任务列表和家长代打卡。
- miniprogram/pages/child-settings：孩子昵称、内置头像和打卡模式设置。
- miniprogram/services/api：本地演示与云端函数统一入口。
- miniprogram/services/demo-store：当前设备本地演示数据，不支持跨设备同步。
- cloudfunctions/bootstrap：首次家庭初始化，创建两个孩子档案和十项默认任务。
- cloudfunctions/getDashboard：校验家庭/孩子访问权限并读取任务、积分进度。
- cloudfunctions/checkInTask：校验操作者模式，在事务中创建完成记录、积分流水并更新余额。
- cloudfunctions/updateChildProfile：家长更新孩子昵称、头像和打卡模式。
- cloudfunctions/getRewards：读取当前孩子的奖品池、抽奖资格和历史记录。
- cloudfunctions/managePrizes：家庭家长管理奖品与抽奖规则。
- cloudfunctions/drawPrize：抽奖服务，事务内扣积分、减库存、写积分流水和中奖记录。
- shared/domain/draw：抽奖资格、权重抽样和本地演示余额计算纯函数。

## 8. 首批边界

当前代码已提供双孩子档案初始化、头像选择、家长代打卡、本地演示模式、打卡事务、奖品管理、抽奖中心、宝箱/转盘展示、抽奖历史、奖品库存和抽奖事务。抽奖服务将积分扣减、负向积分流水、奖品库存更新、draw_records 和孩子余额更新放在同一 CloudBase 事务中，并以 childId + requestId 实现请求幂等。
真实 CloudBase 环境尚未配置，新增云函数需要分别部署；微信开发者工具编译、真实云环境事务冲突/回滚和真机 UI 尚未验收。孩子身份绑定、孩子自主端完整流程、管理纠错 UI 仍为后续事项。
