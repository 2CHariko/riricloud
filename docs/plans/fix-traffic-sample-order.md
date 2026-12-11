---
title: "修复物理流量重复入账"
type: plan
status: active
target_version: "Unreleased"
created_at: "2026-12-12"
author: "Contributors & Maintainers"
---

# 修复物理流量重复入账

Master 在异步查询前接收心跳，使用持久账务水位识别迟到快照。Agent 用持久内核代次和采样序号区分乱序与真实重启。存量配额不回算，旧 Agent 保留按方向高水位的兼容模式。

- [x] 用真实 SQLite 复现 110 字节被重复记为 210 字节。
- [x] 实现双端协议 v2 扩展、追加迁移、队列顺序和回退保护。
- [x] 更新双端变更日志、接口、架构、数据模型和部署文档。
- [x] 完成本地 `pnpm gate`、真实 Sing-box 对账及 Windows 原生回归（102 项 Jest 测试和 7 项脚本测试）。
- [ ] 经独立授权备份双库、分批部署并观察拒收及真实重启。

PR #274 的 ARM64 原生任务先后在 Naive 鉴权后正控和 VLESS 监听释放检查失败。夹具为 Linux 监听选择系统临时源端口范围外的端口。Naive 负例之后使用新客户端发出一次有效鉴权，以验证同一落地服务仍正常。保留错误凭据零请求、有效凭据精确请求计数和全部监听清理断言。
