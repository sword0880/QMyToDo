# QMyToDo 技术架构说明

> 版本：0.2  
> 状态：首版骨架设计；真实云环境待配置

## 1. 技术选型

- 微信原生小程序：WXML、WXSS、JavaScript。
- CloudBase 云函数：承载身份解析、权限校验和业务写入。
- CloudBase 文档型数据库：家庭、孩子、任务、完成记录、积分流水。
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
- shared/domain：纯业务规则，便于 Node.js 单元测试。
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
- shared/domain：打卡权限与积分门槛纯函数。

## 8. 首批边界

首批代码已提供双孩子档案初始化、头像选择、家长代打卡、本地演示模式、云函数打卡接口、操作者审计字段、事务幂等和积分流水。孩子身份绑定、孩子自主端完整流程、抽奖和管理纠错 UI 后续迭代。
