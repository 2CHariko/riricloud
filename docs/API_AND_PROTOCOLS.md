# 接口与通信协议规范 (API & Protocols)

所有 HTTP 接口基于 `http(s)://<master-host>/api/v1` 前缀。

生产环境推荐由 Nginx 负责 HTTPS 终止、反向代理和边缘路由。后端唯一真实订阅接口仍为 `GET /api/v1/sub/:token`；伪静态订阅地址由 Nginx 将严格匹配的 UUID 单段路径内部 rewrite 到该接口，不新增 NestJS 路由或通用代理 middleware。

> **API 文档与安全（Swagger / OpenAPI）**：主控端支持自动生成 OpenAPI 交互文档（路径 `/api/docs` 与 `/api/docs-json`）。出于公网部署安全基线考虑，生产环境（`NODE_ENV=production` 或 `RIRICLOUD_ENV=production`）**默认关闭** API 文档挂载（访问返回 404）；开发与测试环境默认开启。若需在生产环境中开启调试，可在环境变量中显式配置 `ENABLE_SWAGGER=true`（兼容 `RIRICLOUD_ENABLE_SWAGGER=true`）。
>
> **实现状态（v0.6.12）**：标注 ⭐ 的端点已实现；其余端点为完整版规划，随对应里程碑落地。浏览器面板登录通过 `HttpOnly`、`SameSite=Lax` Cookie 保存 JWT；兼容脚本仍可使用 `Authorization: Bearer`，但登录/注册 JSON 不再返回 JWT。除 `@Public()` 显式放行的端点（登录、注册、验证码发送、CAPTCHA、本地订阅、版本、站点公开信息、Agent 二进制下载和 SSE 连接）外一律需要鉴权；管理员端点要求 `role=ADMIN`。AgentToken 只允许通过 `X-Agent-Token` 请求头传递，禁止放入 URL query。
>
> **首管理员引导**：系统不提供「首个注册用户自动成为管理员」机制。生产启动由 `ADMIN_EMAIL` 与 `ADMIN_PASSWORD` 显式创建首管理员；完整 Prisma seed 的演示账号只允许在非生产环境且显式 `AUTO_SEED=true` 时使用。
>
> **统一分页结构**：列表端点返回 `{ data: T[], total: number, page: number, pageSize: number }`；查询参数 `page`（默认 1）、`pageSize`（默认 20，上限 100）。
>
> **管理操作保护规则**：管理员不能删除自己、不能修改自己的角色（防锁死）；批量封禁/解封/删除操作在服务端逐条执行且自动跳过操作者自身。

### 1.1 认证模块 (`/auth`)
- `POST /auth/register`：用户注册。⭐
  - 请求：`{ email, password(8~64), nickname?(2~20), verificationCode?(6位), captchaToken?, captchaAnswer?, turnstileToken? }`；密码需满足系统设置的密码复杂度策略：长度满足动态 `passwordMinLength`，字符类别满足 `passwordRequire*` 开关（默认须含小写字母与数字，全部关闭时仅校验长度）；注册开关（SystemSetting `registrationEnabled`）关闭时返回 403，邮箱已存在统一返回 400 `注册信息无效`，并通过 `emailDomainMode` / `emailDomainList` 过滤。启用 `emailVerificationEnabled` 时必须提供已验证的 `REGISTER` 邮箱验证码；未启用邮箱验证但 `captchaMode` 非 `OFF` 时必须提交对应 CAPTCHA 凭据。注册成功且开启邮箱验证时自动标记 `emailVerifiedAt`。
  - 响应：`{ authenticated: true }`，并通过 `Set-Cookie` 建立 HttpOnly 会话（注册即登录）。新用户固定 `role=USER`，服务端分配全局唯一的 6 位数字 `uid`，昵称留空时回退为 `用户_<UID>`；初始余额发放 `defaultBalance`（分）；配置 `defaultPlanId` 时自动激活公开套餐并同步订阅镜像，未配置时新用户无默认有效订阅。
- `POST /auth/login`：登录并通过 HttpOnly Cookie 建立 JWT 会话，响应 `{ authenticated: true }`。⭐
- `POST /auth/logout`：递增当前用户 `sessionVersion` 使现有 JWT 立即失效，并清除认证 Cookie。⭐
- `POST /auth/reset-password`：找回/重置登录密码。⭐
  - 请求：`{ email, code(6位数字), newPassword(8~64) }`。
  - 邮箱不存在、验证码错误或过期时统一返回 400 `重置请求无效`；新密码需满足系统设置的密码复杂度策略（`passwordMinLength` 与 `passwordRequire*` 开关）；核验 `RESET_PASSWORD` 验证码后使用 bcrypt 加密更新密码，并递增 `sessionVersion` 使旧会话失效。
  - 存量或未核验邮箱的用户重置成功后，系统自动将其标记为已核验（`emailVerifiedAt = now()`），并向在线节点推送配置恢复其节点代理访问。
  - 响应：`{ success: true, message: '密码重置成功' }`。
- `GET /auth/me`：获取当前登录用户的详细信息、套餐、角色、邮箱核验状态 (`emailVerifiedAt`) 与订阅邮件偏好 (`subscriptionEmailNotificationsEnabled`)；用户自身视图额外返回 `uid`、`nickname`、`balance`（分）和 `uuid`。⭐

### 1.2 用户面板 (`/user`)
- `GET /user/dashboard`：获取个人仪表盘数据（总配额、已用流量、剩余有效期、可用线路数及线路摘要）。⭐ **Deprecated**：前端已下线独立仪表盘并统一使用 `GET /user/subscription`；该接口仍保留以兼容外部脚本。
- `GET /user/nodes`：兼容路径，获取当前用户有权访问的线路列表（响应同时保留 `nodes` 镜像字段）。⭐
- 用户订阅页面使用 `/user/subscription` 数据展示当前套餐可用线路；用户侧不再提供独立线路页面。
- `POST /user/reset-sub`：重置用户的 `subscriptionToken`（防止订阅泄漏）。⭐ 响应 `{ subscriptionToken }`；旧链接立即失效（404）；若当前用户未绑定有效订阅返回 400。
- `POST /user/change-password`：修改当前登录密码。⭐ 请求 `{ oldPassword, newPassword }`；新密码需满足系统设置的密码复杂度策略（`passwordMinLength` 与 `passwordRequire*` 开关）；旧密码校验通过后使用 bcrypt 更新。
- `PATCH /user/profile`：修改当前用户昵称。⭐ 请求 `{ nickname }`，服务端清洗首尾空白并限制为 2~20 个字符；响应 `{ uid, nickname }`。
- `PATCH /user/notification-preferences`：修改当前用户订阅邮件偏好。⭐ 请求与响应均为 `{ subscriptionEmailNotificationsEnabled: boolean }`；关闭后不再接收流量预警与套餐到期邮件，安全验证邮件不受影响。
- `POST /user/verify-email`：核验当前账号邮箱所有权。⭐ 请求 `{ code }`（6 位数字验证码，需登录态）；核验 `VERIFY_CURRENT_EMAIL` 验证码成功后更新 `emailVerifiedAt = now()` 并向节点推送配置恢复订阅与节点连接，响应 `{ verified: true, emailVerifiedAt }`。
- `POST /user/change-email`：换绑当前账号邮箱。⭐ 请求 `{ newEmail, verificationCode, currentPassword }`；验证码必须是发往新邮箱且行为为 `CHANGE_EMAIL` 的有效 6 位验证码，当前密码使用 bcrypt 二次确认，邮箱唯一性检查与更新完成后标记 `emailVerifiedAt = now()` 并向节点推送配置，返回 `{ updated: true, email }`。
- `POST /user/reset-uuid`：重置当前用户代理凭据（底层为 UUID）。⭐ 响应 `{ uuid }`；更新后向在线 Agent 全量推送配置，旧代理凭据立即失效。
- `GET /user/wallet`：查询账户钱包摘要。⭐ 响应 `{ balance, totalIncome, totalExpense, transactionCount }`，金额单位均为分。
- `GET /user/wallet/transactions?page&pageSize`：查询当前用户余额流水。⭐ 返回统一分页结构，流水包含 `amount`、`balanceBefore`、`balanceAfter`、`type`、`description`、`createdAt`。
- `POST /user/wallet/redeem`：兑换卡密。⭐ 请求 `{ code }`；卡密核销、购买身份分类额度占用和余额入账/套餐订阅履约在同一 SQLite 事务内完成，并发兑换不得重复发奖或突破上限。卡密不区分大小写（服务端统一大写归一）；接口按用户限流（默认 5 次/分钟），超限返回 429。套餐卡遵守套餐购买限购；已有有效订阅时返回 409 且不核销，可稍后重试。软删除卡仍可兑换。
- `GET /plans/public`：公开套餐市场列表。⭐ 返回公开套餐及其价格、流量、有效期、`trafficResetMode`、节点匹配模式、`purchaseLimitPerUser`（`null` 不限购）、`allowRenewal` 与 `deviceLimit`（`0` 不限）。
- `GET /user/subscription`：查询当前用户唯一订阅、可用线路、套餐购买额度与在线设备策略。⭐ 无订阅时返回 `{ subscription: null, lines: [], nodes: [], planClaims: [], deviceManagement }`；无有效权益（过期、耗尽、禁用或未满足邮箱验证）仍可查看订阅状态，但连接资源为空。`lines` 与 `nodes` 使用同一安全摘要：名称、协议、端点、标签、状态与 `capabilities{trafficMetered,localLimitsSupported,credentialRevocable}`，不包含 params、原始 JSON、上游凭据或源 URL/Header。线路为套餐 ALL/TAGS/EXPLICIT 匹配与用户额外授权的并集，与实际客户端订阅使用同一资源解析；EXTERNAL 不提供本地流量/速率/设备执行或共享凭据追回能力。订阅视图包含 `trafficResetMode`、`nextTrafficResetAt` 和 `extraLineIds`；`deviceManagement` 不可用时为 null。
- `GET /user/subscription/devices`：查询当前用户设备策略及在线设备明细。⭐ 返回 `{ onlineDeviceCount, configuredDeviceLimit, effectiveDeviceLimit, deviceLimitSource, configuredDeviceLimitSource, deviceLimitEnabled, devices }`；每台设备按客户端 IP 聚合，含连接数、首次/最近上报时间及节点/线路明细。
- `DELETE /user/subscription/devices?ip=<IP>`：踢下线当前用户指定 IP；省略 `ip` 时踢下线所有当前在线设备。
- `POST /user/subscription/devices/kick-all`：踢下线当前用户全部在线设备。踢设备返回 `{ taskId, requested, notifiedNodes, kickedIps }`，只向当前报告了该用户设备的在线节点发送任务；设备管理服务未注入时返回 400。
- `POST /user/subscription`：订购公开套餐。⭐ 请求 `{ planId }`；已有有效订阅返回 409；达到该套餐每用户限购次数时返回 409；成功后写入购买台账并按套餐价格扣款、写入 `PLAN_BUY` 流水（0 元套餐不产生钱包流水），余额不足返回 400。
- `POST /user/subscription/renew`：续费当前套餐。⭐ 无请求体；`allowRenewal=false` 时返回 409；续费不消耗限购次数，按当前套餐价格扣款，顺延 `durationDays`、重置当期已用流量并写入 `PLAN_RENEW` 流水。
- `POST /user/subscription/upgrade`：即时升配。⭐ 请求 `{ planId }`；目标等于当前套餐、价格更低或达到目标套餐限购次数时返回 409；通过校验后消耗一次限购名额、写购买台账、全价扣款、切换套餐、重置已用流量并按新套餐重算周期，写入 `PLAN_UPGRADE` 流水。
- `POST /user/subscription/cancel`：取消当前订阅。⭐ 状态变为 `CANCELED`，到期前保留使用权。
- `POST /user/subscription/reset-token`：重置当前订阅 Token。⭐ 旧订阅链接立即失效，并同步兼容的 User 镜像字段；无订阅返回 400。

**直连代理池（v0.9.0，完整规约见 §5）**
- `GET /user/proxy-pool/keys`：列出当前账号的全部直连代理凭据。⭐ 响应 `{ keys[], limit }`。
- `POST /user/proxy-pool/keys`：创建直连代理凭据。⭐ 请求 `{ name, whitelistIps? }`；服务端生成 `pk_<24 位十六进制>` 用户名与 24 字节 base64url 密码。
- `PATCH /user/proxy-pool/keys/:id`：更新凭据名称、来源 IP 白名单或启停状态。⭐
- `DELETE /user/proxy-pool/keys/:id`：删除凭据并即时从节点配置中吊销。⭐
- `POST /user/proxy-pool/keys/:id/rotate-password`：轮换凭据密码（旧密码立即失效）。⭐
- `POST /user/proxy-pool/keys/:id/rotate-token`：轮换免登录拉取令牌。⭐
- `GET /user/proxy-pool/nodes?keyId&lineIds`：当前用户/Key的授权Mixed直出及上游中继端点与容量资格，详见§5。⭐
- `GET /user/proxy-pool/export?format&protocol&keyId&lineIds&token`：多格式导出与免登录拉取。⭐ 支持 Cookie 登录态或 `?token=<exportToken>` 二选一。

### 1.2.1 帮助中心与使用文档 (`/help`)
- `GET /help/articles?platform&locale`：获取已发布的帮助文档列表。⭐ 支持按平台（`WINDOWS` / `MACOS` / `IOS` / `ANDROID` / `ROUTER` / `FAQ` / `GENERAL`）和语言（`zh-CN` / `en-US`）过滤，正文与摘要自动基于当前登录用户身份和站点配置完成动态变量插值（如 `{{subscription_url}}`、`{{clash_import_url}}`、`{{shadowrocket_import_url}}`、`{{site_name}}` 等）；响应按 `sortOrder` 升序排列。
- `GET /help/articles/:slug?locale`：根据别名查询单篇文档详情。⭐ 返回包含完整变量插值正文的文档对象；未发布或不存在返回 404。

### 1.3 管理员模块 (`/admin`)

#### 用户管理
- `GET /admin/users?page&pageSize&search&role&isActive&subscriptionStatus&planId`：分页查询。⭐ `search` 为 6 位 UID 精确匹配，或昵称/邮箱模糊匹配；支持角色、账号状态、订阅状态（支持 `ACTIVE`、`CANCELED`、`EXPIRED`、`REVOKED` 及 `NONE` 筛选无订阅）与套餐筛选（支持指定套餐 UUID 及 `NONE` 筛选无套餐用户）；响应为统一分页结构，列表项返回 `uid` 与 `nickname`，不含 `passwordHash`/`uuid`/`subscriptionToken`，并聚合返回 `subscription{ id, status, trafficLimitBytes, trafficUsedBytes, startedAt, expireAt, trafficResetMode, nextTrafficResetAt, extraLineIds, plan{id,name} }`；同时含 `onlineDeviceCount`、`configuredDeviceLimit`、`effectiveDeviceLimit`、`deviceLimitSource` 与 `configuredDeviceLimitSource`。
- `POST /admin/users`：创建用户。⭐ 请求 `{ email, password(8~64), role?, planId?(UUID|null), trafficLimitBytes?, expireAt?(ISO|null), deviceLimit?(0..1000|null) }`；`deviceLimit: null` 跟随订阅套餐，`0` 显式不限，正数为用户覆盖；密码需满足系统设置的密码复杂度策略（`passwordMinLength` 与 `passwordRequire*` 开关）；指定 `planId` 时在同一事务内创建唯一订阅，套餐配额与期限由所选套餐决定（可由服务端可选参数覆盖）；明确传 `planId: null` 或留空创建无套餐无订阅用户（配额为 0）；省略 `planId` 时自动绑定“体验套餐”（无该名称时取首个公开套餐）；邮箱冲突 409。
- `PATCH /admin/users/:id`：部分更新。⭐ 请求任意子集 `{ role?, trafficLimitBytes?(>0), expireAt?(ISO|null，null=永久), isActive?, password?(8~64，管理端重置), deviceLimit?(0..1000|null) }`；`deviceLimit: null` 跟随订阅套餐，`0` 显式不限，正数为用户覆盖；管理端设置新密码时同样需满足系统设置的密码复杂度策略（`passwordMinLength` 与 `passwordRequire*` 开关）。
- `GET /admin/users/:id/devices`：管理员查询目标用户设备策略与在线设备明细，响应结构同用户侧设备查询。⭐
- `DELETE /admin/users/:id/devices?ip=<IP>`：管理员踢下线指定 IP；省略 `ip` 时踢下线全部当前在线设备。
- `POST /admin/users/:id/devices/kick-all`：管理员踢下线目标用户全部在线设备。踢设备响应 `{ taskId, requested, notifiedNodes, kickedIps }`，仅投递给当前有该用户在线设备报告的节点。
- `POST /admin/users/:id/reset-subscription-token`：管理员重置用户订阅 Token。⭐ 同步更新订阅实例与兼容的用户镜像字段，旧链接立即失效；目标用户未绑定有效订阅时返回 400。
- `POST /admin/users/:id/adjust-balance`：管理员人工调账。⭐ 请求 `{ amount, description? }`，`amount` 为带符号分值；禁止调账后余额为负，并写入 `ADMIN_ADJUST` 流水。
- `DELETE /admin/users/:id`：删除用户（级联删除流量记录与余额流水）。⭐
- `POST /admin/subscriptions/users/:userId`：管理员为用户分配/绑定套餐。⭐ 请求 `{ planId, status?, trafficLimitBytes?, trafficUsedBytes?, expireAt?, addDays?, extraLineIds? }`；在同一事务内创建唯一订阅并同步 User 镜像字段。
- `PATCH /admin/subscriptions/:id`：管理员更新用户订阅或彻底取消订阅。⭐ 支持调整状态、配额、已用流量、到期时间与额外线路授权；传入 `planId: null` 时彻底取消订阅并删除订阅记录，同一事务内将用户镜像配额与已用流量置 0、到期时间置 null，并清空额外线路授权（`userLineGrant`），向边缘节点下发同步。
- `POST /admin/subscriptions/:id/reset-token`：管理员重置指定订阅的 Token。⭐

用户创建/更新/删除及订阅变更均会触发向全部在线 Agent 推送 `config_sync`（订阅资格变化实时生效）。

#### 流量统计
- `GET /admin/traffic/overview?range=today|24h|7d|30d`：管理员查询全站流量统计。⭐ `range` 省略时默认为 `today`；响应包含 `summary`（总上行、总下行、物理/计费流量、活跃线路/用户）、连续补零的 `timeSeries`、按计费流量降序排列的 `lineRankings`、按物理流量降序排列且最多返回 100 条的 `userRankings`，以及 `rate`/`rateSeries` 节点网络吞吐统计。`userRankings` 每项包含 `userId`、邮箱、角色、账号状态、当前套餐名称、周期上行/下行/物理总量、倍率折算计费量和占全站物理流量百分比；用户计费量按每条流水归属线路的倍率加权。速率统一为 `bytes/s`；`today`/`24h` 的速率按 5 分钟、`7d` 按 30 分钟、`30d` 按 1 小时输出。`rate` 的当前值只汇总在线且未超时节点，历史平均值按指标采样数计算，峰值为各节点桶峰值之和的近似全站峰值；速率不参与计费。
- `GET /admin/traffic/users/:userId?range=today|24h|7d|30d`：管理员查询指定用户的流量画像。⭐ 响应包含当前订阅/配额、选定周期 `summary`、补零时序和线路消耗清单；用户不存在返回 404，`userId` 必须为 UUID。

Agent 心跳写入 `TrafficLog` 时，Master 会优先关联该节点排序最靠前的 ACTIVE 入口线路；没有匹配线路时保留 `lineId=null`。聚合历史流水时会按节点首选 ACTIVE 入口线路回退归组，仍无法归属的数据标记为“未分配线路（节点直连）”。

#### 节点管理
- `GET /downloads/agent-installer`：仅通过 `X-Agent-Token` Header 鉴权，按 `platform/mode/format` 渲染预配置安装脚本并返回 `Cache-Control: no-store`；存在 `token` query 时直接返回 `401`，即使同时带有效 Header 也拒绝，避免凭据进入 URL、历史与访问日志。创建/轮换响应中的原生一键命令使用 Header 下载，保留免交互预配置功能。
- `GET /admin/nodes`：获取所有节点详情（不返回 AgentToken，包含遥测状态、承载线路摘要与派生端口）。返回字段包含网络可达性 `reachability`（`PUBLIC` | `NAT`）。启动 bootstrap 会自动创建 `isLocal=true` 的 `Master-Local` 系统节点；Docker/发行包默认由 Master 内置 Agent 自动上线。⭐
- `GET /admin/nodes/:id`：获取单个节点详情（含承载线路、入口/出口角色、派生端口、安装命令、Agent/内核版本画像与最近探针快照）。⭐ 响应节点对象包含加性字段 `pendingVersionConfirm`（可选，向后兼容）：升级任务完成但心跳上报的 `agentVersion` 尚未达到目标版本时的待确认信息 `{ taskId, expectedVersion, completedAt }`，用于提示“Agent 重启可能失败”；版本对账窗口为主控侧 15 分钟，确认或超时后字段回到 `null`。同时返回 `singboxLogMode`（`NORMAL`/`INFO`/`DEBUG`，已过期诊断会折算为 `NORMAL`）、`singboxLogModeUntil`、`supportsSingboxLogCapture` 与 `supportsAgentLogRotation`。WS 协议契约本身无变更。普通详情与列表不返回 AgentToken 明文、密文或哈希，也不返回关联入口/落地/目标线路的原始 `paramsJson`（避免共享密码和传输私钥随关系展开），详情安装命令使用终端输入凭据，保留独立且需管理员鉴权的预配置脚本/离线包下载入口。安装命令的公开地址优先使用系统设置 `publicBaseUrl`，其次使用 `RIRICLOUD_PUBLIC_URL`，最后使用当前请求的 `X-Forwarded-Proto` + `X-Forwarded-Host`/`Host` 自动匹配。
- `GET /admin/nodes/:id/offline-package?platform=<os-arch>`：管理员下载指定节点的完整 Agent 离线安装包（流式压缩包：Windows `.zip`，Linux/macOS `.tar.gz`）。⭐ 需管理员 JWT 鉴权；内嵌该节点预配置的 `config.yaml`、平台二进制与全自动化免交互安装/卸载脚本。
- `GET /admin/nodes/:id/install-script?platform=<os-arch>&format=bat|sh|ps1`：管理员下载指定节点的预编排免交互安装脚本（Windows 默认为 `.bat`，Linux/macOS 为 `.sh`）。⭐ 需管理员 JWT 鉴权；内嵌固化该节点的 AgentToken 与 MasterUrl，响应附加 `Content-Disposition: attachment` 供浏览器或脚本一键下载。
- `POST /admin/nodes`：创建节点基础信息（生成 AgentToken 与多目标安装命令）。⭐ 请求 `{ name?, serverHost?, reachability?: "PUBLIC"|"NAT", communicationMode?: "WS"|"HTTP" }`；`reachability` 默认为 `PUBLIC`，当为 `NAT` 时 `serverHost` 可选（默认回退为 `127.0.0.1`）；NAT 节点仅可作为中继落地出口节点，禁止作为直连入站或中继入口节点。线路通过 `/admin/lines` 独立管理，创建后响应 `{ node, agentToken, installCommand, installCommands, uninstallCommand, windowsUninstallCommand }`，其中 AgentToken 仅在本次创建响应中返回一次。命令中的下载 URL、HTTP 轮询地址和 WS/WSS 地址使用同一公开地址解析结果。`installCommands` 结构：`{ ws, http, dockerWs, dockerHttp, adminScriptUrl, native: { linux, macos, windows }, portable: { linux, macos, windows }, offline: { packageDownloadUrl, adminPackageUrl, windows, linux } }`（每项均为 `{ ws, http }` 命令对，`adminScriptUrl` 为专属免交互脚本下载路径）：`ws/http` 为兼容保留的 POSIX 原生安装键；`native.windows` 为 Windows CMD 与 PowerShell 跨终端通用的免交互安装命令（拉取并执行预编排自提权 `.bat` 批处理，支持直接双击运行）；`native.linux` / `native.macos` 为预编排免交互 shell 命令（`curl | sudo sh`）；`portable.*` 为免安装直接运行命令；`offline.*` 包含各操作系统终端一键 curl/unzip/install 离线部署命令。`windowsUninstallCommand` 为 Windows 管理员 PowerShell 卸载命令。
- `POST /admin/nodes/:id/rotate-token`：轮换远程节点 AgentToken。⭐ 管理员确认后立即使旧凭证失效、断开在线 Agent 并将节点标记为 `OFFLINE`；响应 `{ nodeId, agentToken, installCommand, installCommands, uninstallCommand, windowsUninstallCommand }`（`installCommands` 结构同创建节点），新 Token 及含凭据的预配置命令仅在本次轮换响应中返回；普通节点详情使用需输入 Token 的安装命令。`isLocal=true` 的 `Master-Local` 返回 `409`，必须通过主控配置重置凭证。
- `PATCH /admin/nodes/:id`：部分更新。⭐ 请求任意子集 `{ name?, serverHost?, reachability?: "PUBLIC"|"NAT", configOverride?(string|null) }`；若节点被现有直连线路或中继入口引用，修改为 `NAT` 将返回 `409`；`configOverride` 为高级模式完整 sing-box 配置顶层覆盖 JSON（须为合法 JSON 对象，传 `null` 清除；合并语义见 `docs/DATA_MODELS.md` §3.2）；保存成功后若节点在线即向其推送 `config_sync`。
- `DELETE /admin/nodes/:id`：删除远程节点。⭐ 先断开该节点在线 Agent（close 4001），再硬删除；承载线路与 `TrafficLog` 级联删除；残留 Agent 重连时按无效 AgentToken 拒绝。`isLocal=true` 的 `Master-Local` 为系统保留节点，删除请求返回 `409`，只能通过禁用内置 Agent 或停止 Master 进程使其离线。
- `POST /admin/nodes/:id/reload`：向指定节点的 Agent 发送热重载指令。⭐
- `POST /admin/nodes/:id/log-diagnostics`：仅允许在线且能力包含 `singbox_log_capture` 的节点开启临时 Sing-box 诊断。⭐ 请求 `{ level: "INFO"|"DEBUG" }`，固定持续 30 分钟；开启会清理配置缓存并重启 Sing-box，响应 `{ nodeId, enabled: true, level, expiresAt, requested }`。诊断日志可能包含敏感连接信息，服务端仍执行脱敏。
- `DELETE /admin/nodes/:id/log-diagnostics`：停止指定节点诊断并恢复 `NORMAL`；清理配置缓存并触发 WS `config_sync` 或等待 HTTP 下一次 poll，响应 `{ nodeId, enabled: false, level: "NORMAL", expiresAt: null, requested }`。
- `POST /admin/nodes/batch-upgrade`：管理员对多个节点批量下发 Agent 升级任务。请求 `{ ids: UUID[], resourceId?: UUID }`；`ids` 必须为 1~100 个唯一节点 UUID。省略 `resourceId` 时按各节点架构选取主控默认 Agent 资源；指定时须为 ACTIVE Agent 资源，并须为每个目标节点架构提供可用资产。接口复用单节点资源解析、SHA-256 校验和持久化部署任务，不接受自定义 URL；Master-Local 节点可参与，DISABLED 节点跳过。有限并发逐节点执行，单项失败不阻塞其他节点。响应 `{ total, succeeded, failed, results: [{ nodeId, taskId?, status: "DISPATCHED"|"QUEUED"|"FAILED", requested?, message? }] }`；WS 在线且发送成功为 `DISPATCHED`，HTTP 轮询、离线或暂不可投递的已建任务为 `QUEUED`，节点禁用/不存在或资源解析、任务创建失败为 `FAILED`。错误消息不得包含下载 URL 或 SHA-256；升级结果仍通过既有节点任务历史与回执查询。
- `POST /admin/nodes/:id/upgrade`：下发 Sing-box 或 Agent 远程升级任务。⭐ 请求 `{ target: "singbox"|"agent", version?, url?, sha256? }`；省略 `url/sha256` 时由 Master 按节点 `osArch` 自动选择内置版本并生成带 AgentToken 的内部下载地址，二者必须同时提供才能使用自定义来源。Agent 下载后校验 SHA-256，返回 `{ taskId, requested }`。
- `POST /admin/nodes/:id/probe`：下发网络探针任务。⭐ 请求 `{ probes: [{ type: "tcp"|"dns"|"icmp", target, port?, timeoutMs? }] }`，最多 8 项；返回 `{ taskId, requested }`。回执会持久化到节点 `lastProbeResult`。
- `POST /admin/nodes/:id/restart-agent`：请求 Agent 自身平滑重启。⭐ 返回 `{ taskId, requested }`，Agent 在回执后使用原始命令行参数重新启动。
- `GET /admin/nodes/:id/tasks`：分页查询该节点的升级分发任务（`page`/`pageSize`/`status`），行内含资源版本摘要与 `previousAssetId`；配合任务重试/回滚接口使用。⭐ 自定义 URL 升级（`POST /admin/nodes/:id/upgrade` 传 `url`+`sha256`）同样落库为任务行（`assetId`/`releaseId` 为空，版本摘要回退任务 payload 中的 `version`），获得部署历史、重试与回滚能力。
- `GET /admin/nodes/:id/tasks/:taskId`：查询探针/升级任务状态。⭐ 返回 `{ taskId, status: "PENDING"|"QUEUED"|"COMPLETED", success?, message? }`；任务结果由 Master 进程内短期保存，不引入外部队列。持久化的升级分发任务另见 §2.4 的重试 `POST /admin/nodes/:id/tasks/:taskId/retry`（FAILED/COMPLETED 可重试）与回滚 `POST /admin/nodes/:id/tasks/:taskId/rollback`（存在 `previousAssetId` 时按上一版本资源重新下发，`operation=ROLLBACK`）。
- `POST /admin/nodes/reality-keypair`：管理员生成一套新的 Reality 参数：X25519 密钥对（32 字节裸密钥 base64url，等价 `sing-box generate reality-keypair`）与单个密码学随机 Short ID（8 字节，16 位小写十六进制）。⭐ 响应 `{ privateKey, publicKey, shortIds: string[] }`，保留接口地址与原公私钥字段，新增 `shortIds` 向后兼容；响应 `Cache-Control: no-store`。本接口不落库、不下发 Agent 配置，供线路向导「生成参数」按钮使用；前端同时替换三个草稿字段，保存线路后才持久化并推送。已有线路保存新参数后，客户端需更新订阅；取消或生成失败保留原草稿。不隐式轮换未点击生成按钮的已有线路参数。

  E2E 联动评估（2026-10-05）：已检索 `scripts/dev-e2e*` 与现有测试/fixture；联调创建线路直接提交 Reality 参数，不调用此生成接口，原固定 Short ID 夹具和缺省密钥生成语义保持，启动与 Agent 协议无需调整。新增回归覆盖生成参数不落库/不推送、显式保存替换且详情隐藏私钥，以及生成值在 Agent、Mihomo/Sing-box 客户端编译中的一致性。

#### 二进制分发中心
- `GET /downloads/agent`：公开返回 Agent 二进制流。⭐ 安装器通过 `User-Agent: riri-agent-installer/<os>-<arch>` 声明目标平台，并通过 `X-Agent-Token: <AGENT_TOKEN>` 鉴权；缺省目标为 `linux-amd64`。该端点无需 JWT，但必须提供 Header 凭据，不接受 query token；响应设置 `Cache-Control: no-store` 与 `Referrer-Policy: no-referrer`。
- `GET /downloads/agent-installer`：公开返回按平台渲染的 Agent 安装脚本。⭐ 支持通过 `User-Agent: riri-agent-installer/<os>-<arch>` 或查询参数 `?format=bat|sh|ps1` 声明目标平台；鉴权支持 `X-Agent-Token` 请求头或 `?token=<AGENT_TOKEN>` 查询参数；传 `?token=` 时直接生成内嵌固定 Token 与 MasterUrl 的预编排免交互安装脚本；支持 `?download=1` 附加 `Content-Disposition: attachment` 下载头。Windows 默认返回带管理员自提权检测与内嵌 PowerShell 引擎的自包含 `.bat` 批处理脚本（CRLF 换行，兼容 CMD 与 PowerShell，支持直接双击执行，亦可通过 `format=ps1` 返回纯 PowerShell 脚本），POSIX 平台返回 POSIX sh 脚本（`text/x-shellscript`），响应 `Cache-Control: no-store`。脚本内嵌：Agent 版本（主控捆绑 `AGENT_VERSION`）、目标系统架构（`RIRI_TARGET_ARCH`）、GitHub 仓库与加速镜像列表（系统设置 `githubRepoUrl`/`githubMirrorUrls`）、主控兜底下载地址与预期 SHA-256。脚本采用标准化 4 阶段执行模型：**[1/4] 环境检查**（Windows 智能唤起 UAC 提权窗口或在非交互环境友好阻断，Linux/macOS 自动通过 sudo 提权重新调用；校验系统与包目标架构一致性；检查基础工具）、**[2/4] 镜像测速与下载**（GitHub Release 直连/镜像 Range GET 测速择优，`curl --progress-bar` 可视化进度下载，全部失败回退主控内置二进制）、**[3/4] 二进制校验与部署**（`checksums.txt` / 主控嵌入 SHA-256 校验，热重装前平滑停止既有运行服务避免 Windows 进程文件锁冲突）、**[4/4] 服务注册与健康检查**（执行 `riri-agent install` 注册系统服务，等待 2~3 秒拉取服务运行状态，终端回显包含状态、配置路径、日志路径与 status/doctor/logs/restart 快捷命令的运维就绪卡片）。镜像经 `GITHUB_MIRRORS` 环境变量传递给 `riri-agent install`（旧版 Agent 二进制自动忽略）。
- `GET /downloads/agent-offline-package?platform=<os-arch>`：公开返回按目标节点预配的完整 Agent 离线安装包流（Windows 为 .zip，Linux/macOS 为 .tar.gz）。⭐ 仅接受 `X-Agent-Token: <AGENT_TOKEN>` 鉴权；服务端按 Token 匹配有效节点，自动打包内嵌 `config.yaml`（预置主控地址、通信模式与凭据）、适配目标架构的 Agent 与 Sing-box 二进制（缺失时服务端自动从 GitHub/加速镜像抓取并解压打包缓存）、以及零交互自动化安装/卸载脚本（Windows `install.bat` + `install.ps1`，Linux/macOS `install.sh` + `uninstall.sh`），实现目标机器零外网依赖的一键部署。
- `GET /admin/binaries/info`：管理员查询主控版本及各 OS/架构内置 Agent、Sing-box 二进制的版本、大小、SHA-256 和可用状态。⭐
- `POST /admin/binaries/import`：管理员把自定义 Sing-box URL 下载到主控托管目录。⭐ 请求 `{ target: "singbox-linux-amd64"|"singbox-linux-arm64"|"singbox-macos-amd64"|"singbox-macos-arm64"|"singbox-windows-amd64", version, url, sha256 }`；服务端限制 100 MiB，并在落盘前完成 SHA-256 校验。
- `GET /downloads/binaries/:target`：Agent 内部下载端点。⭐ 仅接受 `X-Agent-Token: <AGENT_TOKEN>` 且节点有效、未禁用的请求，响应为二进制流；禁止匿名访问，不接受 query token。

#### 节点线路承载视图
节点不再提供独立的 Inbound CRUD。节点详情只读返回当前作为线路入口/落地的角色、线路协议和派生监听端口（DIRECT/TRANSIT/LANDING）；新建或修改协议、参数、拓扑与端口统一通过线路 API 完成。

#### 线路管理
- `GET /admin/lines?page&pageSize&search&type&status&tag`：分页查询线路，可按名称/地址、类型、启停状态和标签筛选；响应包含 `tag`、`listen`、`protocolType`、脱敏后的 `params`、`certificateId`/`certificate` 简要关联、`targetLineId`/`targetLine` 目标摘要、`topology`（入口/落地节点与端口）、最终生效的 `serverHost/serverPort`、原始 `endpointOverrides` 以及测速快照（`lastLatencyMs`、`lastTestedAt`、`lastTestStatus`、`lastTestMessage`）。旧客户端仍可读取只读 `targetInbound` 摘要。⭐
- `GET /admin/lines/:id`：查询线路详情及入口/落地节点关联、协议参数、证书简要信息、端点解析结果与最新测速快照。⭐
- `POST /admin/lines`：创建线路。⭐ 请求 `{ name, tag?, listen?, type?, protocolType?, params?, relayMode?, targetLineId?, upstreamNodeId?, entryNodeId?, entryPort?, landingNodeId?, landingPort?, allowLanAccess?, certificateId?(UUID|null), endpointOverrideEnabled?, serverHost?, serverPort?, serverName?, host?, landingEndpointOverrideEnabled?, landingServerHost?, landingServerPort?, trafficRate?, tags?, level?, sortOrder?, isPublic?, status?, speedLimitMbps?, tcpFastOpen?, tcpMultiPath?, udpFragment?, udpTimeout?, proxyProtocol?, proxyProtocolAcceptNoHeader? }`；`relayMode` 支持 `BLIND_FORWARD`、`PROTOCOL_PROXY`、`TARGET_LINE` 与 `UPSTREAM_NODE`；当为 `UPSTREAM_NODE` 时落地目标指向已导入的外部上游节点（`upstreamNodeId` 必填），入口 VPS 自动生成对应 Outbound 并纳管入口流量计费。同节点端口冲突校验按实际传输层（TCP/UDP）重叠判定：`SHADOWSOCKS`、`DIRECT` 与 `BLIND_FORWARD` 盲转发入口均按 TCP+UDP 双栈占用校验，禁止与同节点同端口的 TCP 或 UDP（`HYSTERIA2`/`TUIC`）线路冲突。其余参数与约束见下文。⭐
- `UPSTREAM_NODE` 入口支持开启逐用户鉴权的MIXED、HTTP、SOCKS，必须显式params.usersEnabled=true；普通订阅仍用套餐/额外授权用户及内部探针。只有proxyPoolEnabled开启的MIXED才按§5额外注入授权/容量分配的派生ProxyKey，不注入裸pk_；客户端以SOCKS5或HTTP CONNECT接入。无鉴权入口及共享SS仍不可作为计费入口。
- **EXTERNAL 外部直发线路**：创建请求 `{ name, type: 'EXTERNAL', upstreamNodeId, tags?, level?, sortOrder?, isPublic?, status? }`，默认 `DISABLED`、`isPublic=false`。没有 entryNodeId/entryPort/证书/监听/本地倍率或限速设置；协议、端点、连接从上游动态解析。返回入口与 `topology.entry` 为 null，不返回外部秘密。DIRECT/RELAY 必须保留真实入口。公开启用会被 ALL 套餐包含；用户实际获取需通过既有资格和线路授权。
- `PATCH /admin/lines/:id`：部分更新线路，字段同创建请求。⭐ 保存后触发全量 Agent 配置推送防抖。
- `DELETE /admin/lines/:id`：删除线路。⭐ 被 `TARGET_LINE` 中继引用的线路会返回 `400`，必须先解除引用。
- `POST /admin/lines/:id/duplicate`（兼容别名 `/copy`）：复制线路，副本默认禁用；若端口冲突则为副本分配新的可用五位端口。⭐
- `POST /admin/lines/:id/test`：解析并返回最终对外端点、入口/落地节点与端口，不建立真实连接。⭐
- `POST /admin/lines/:id/speedtest`：创建整线路普通延迟测试任务，HTTP 202 `{taskId,state,total}`；body 可省略，旧 `{policy:'MIHOMO_PREFERRED'|'MIHOMO_ONLY'}` 仍兼容接收但实际始终 Mihomo URLTest，不触发兼容或严格回退。系统专用凭据不计用户账单；通过 `/admin/probe-tasks` 轮询/取消，TCP 检查不能代替延迟结果。
- `POST /admin/lines/speedtest-all`：同样返回 HTTP 202，匹配全部启用线路，统一全局连接/进程限额；前端不用 120 秒挂起请求，任务结果分页与状态异步获取。
- `POST /admin/lines/batch-status`：批量启用/禁用线路。⭐ 请求 `{ ids: UUID[], status: "ACTIVE"|"DISABLED" }`。
- `PATCH /admin/lines/reorder`：批量调整排序。⭐ 请求 `{ items: [{ id, sortOrder }] }`。

##### 最终落地代理出站

创建/编辑线路接收可选 `egressProxy: {protocol:'HTTP'|'SOCKS5',serverHost,serverPort,authEnabled,username?,password?,udpEnabled?} | null`。HTTP 为非 TLS CONNECT 代理，仅 TCP；SOCKS5 固定 v5，UDP 默认 false，开启需代理支持 UDP ASSOCIATE。地址为域名/IPv4/IPv6，端口 1～65535；拒绝 URL、未知字段、错误认证组合和 HTTP UDP。POST 省略/null 使用默认出站，PATCH 省略保留、null 清除；对象完整提交非秘密字段，认证开启且密码省略保留原密码，首次认证必须提供非空密码。关闭认证清除凭据，显式空密码报错。

DIRECT 在当前节点执行；BLIND_FORWARD/PROTOCOL_PROXY 仅在最终落地执行，入口连接落地的路径不变。TARGET_LINE 继承目标 DIRECT 出站，不允许自身配置；UPSTREAM_NODE/EXTERNAL 不叠加。切换不支持模式必须显式清除旧配置，复制保留加密配置且副本默认禁用。

管理响应返回脱敏 `egressProxy`（无 password，增加 hasPassword）和 `effectiveEgress:{sourceLineId,nodeId,inherited,proxy}`，不返回原始密文；节点详情关联同样剥离密文。用户摘要与所有客户端订阅不返回出站设置或凭据。目标仍为域名时交给代理解析，不主动本地解析成 IP；不保证客户端已解析的 IP 可还原，也不承诺远端 DNS 的私网安全性。

执行节点有指定出站时，节点高级覆盖不得接管 inbounds/outbounds/route/dns，线路保存/启用与节点覆盖更新均校验冲突。来源白名单/原私网拒绝优先于出站路由，不支持的 UDP 拒绝；代理断开、认证错误和出站配置损坏没有 DIRECT 兜底。保存仅代表提交配置，在线 WS 防抖下发、HTTP 下一轮拉取，Agent 预检及应用回执沿用原契约；应用失败仍保留 last-good，不宣称已切换或即时终止旧连接。目标线路配置版本纳入桥接拨测失效，旧结果不得写回。配置同步使用失效代数防止旧构建污染缓存，各防抖批次只结算本轮等待者。

#### 证书管理
- 全部接口需管理员 JWT；不涉及 ACME 或面板反向代理证书。接受 SAN 叶子证书及按叶子→中间 CA→可选根排列的 fullchain（最多16张），检查可解析性、重复、公私钥匹配、相邻签发及签名。允许自签名、私有 CA、缺少根的链，不联网补链；`chainValidation=PASSED` 仅表示内部校验，`trustValidation=NOT_CHECKED` 明确不等于公信任。
- `GET /admin/certificates?page&pageSize&search&status&association&sort`：默认20、上限100；status=`VALID/EXPIRING/EXPIRED/NOT_YET_VALID`，association=`linked/unlinked`，sort=`expiry-asc/expiry-desc/updated-desc`（默认最先到期）。保留原字段并追加 `currentRevision/fingerprint256/keyType/chainLength/chain/chainValidation/trustValidation`，列表无 PEM/私钥。⭐
- `GET /admin/certificates/:id`：详情返回 PEM 与解密私钥，`Cache-Control: no-store`；`?publicOnly=true` 仅返回元信息，供证书选择器读取当前选项。私钥读取写系统日志。⭐
- `POST /admin/certificates/parse`：请求 `{ certificatePem, privateKeyPem? }`，返回元信息、校验与 `duplicates:[{id,name}]`；重复叶子允许继续保存。⭐
- `POST /admin/certificates`：请求 `{ name, certificatePem, privateKeyPem }`，错误链/私钥返回400；过期或未来证书允许保存。新绑定、启用和内容替换检查有效期及全部关联/桥接实际 TLS 校验名称（精确域名、单层通配符、IP SAN）；历史异常不自动停线，名称修改/停用/解除关联允许。⭐
- `PATCH /admin/certificates/:id`：省略私钥沿用原值；可选 `expectedRevision`（新版 UI 必传），不一致409。内容摘要按规范链及私钥公钥计算，相同内容/改名不生成版本或推送；实际替换在短事务中保存新修订，返回 `{certificate,contentChanged,affectedNodeIds,syncedNodeIds,deploymentSummary}`。`syncedNodeIds` 兼容旧字段，仅代表同步已请求，不代表运行确认。⭐
- `DELETE /admin/certificates/:id`：删除未被线路引用的证书；仍有关联线路时返回 `409`。⭐
- `GET /admin/certificates/summary`：`{total,expired,expiring,notYetValid,invalid,needsAttention}`；类别可重叠，需处理数逐证书去重，仅管理员可见。⭐
- `GET /admin/certificates/:id/lines?page&pageSize&search&lineStatus&relation`：分页关联（含桥接引用），search 按线路名称搜索，lineStatus=`ACTIVE/DISABLED`，relation=`direct/inherited`，过滤后再分页。返回名称/协议/状态/关联节点/实际承载节点/SNI/匹配结果/异常原因，追加 `type/relayMode/targetLine:{id,name}|null/hostingNodes:[{id,name}]`；`hostingNodeIds` 区分盲转发落地与协议代理两端，桥接承载节点取目标线路的真实节点。无 PEM、私钥及节点凭据。⭐
- 列表/详情/更新响应追加 `directLineCount/inheritedLineCount/associatedLineCount`：分别为直接绑定、通过目标桥接使用、按线路去重的总影响数；同一线路同时关联和引用该证书只计一次并归为直接绑定。保留旧 `lineCount` 直接绑定口径。⭐
- `GET /admin/certificates/:id/revisions?page&pageSize`：只返回修订、时间、操作者及元信息，保留当前及最近10个历史版本，绝不返回历史私钥。⭐
- `POST /admin/certificates/:id/preview-update`：与更新同参数，返回新旧有效期/SAN、当前修订、受影响线路及匹配结果，no-store；保存时再次校验。⭐
- `POST /admin/certificates/:id/rollback`：`{revision,expectedRevision?}`（新版 UI 必传 expectedRevision），重新校验历史内容与当前关联线路，创建新的递增修订并全体分发；不支持单节点长期固定旧版，过期/域名不覆盖则拒绝。⭐
- `GET /admin/certificates/:id/deployments?page&pageSize`：修订/节点/目标配置版本/结果（包括历史替代记录）；状态 `WAITING/SENT/ACCEPTED/CONFIRMED/FAILED/TIMEOUT/SUPERSEDED/UNCONFIRMED/UNMANAGED`。WS 真实发送、HTTP 返回配置才记 SENT；接受回执不等于运行，心跳需对应包含该修订的持久快照且内核存活。相同修订的新配置可继续确认，旧回执不得覆盖新目标；旧 Agent 缺字段无法确认，高级覆盖更换证书/私钥或移除入站为未控制。在线发送后120秒超时，HTTP取120秒和三倍轮询周期最大值；离线等待，迟到有效心跳可确认，重启后对账继续。⭐
- `POST /admin/certificates/:id/deployments/retry`：`{nodeIds?:UUID[]}`，限当前实际承载节点，重新请求配置同步；记录审计。⭐
- `POST /admin/certificates/:id/export`：`{format:leaf|fullchain|private-key|bundle}`，响应附件、no-store；bundle为含叶子/fullchain/私钥的 ZIP，秘密下载需 UI 确认。不把秘密放 URL、日志或服务端临时文件。⭐
- 系统设置追加 `certificateExpiryWarningDays`（1~90，默认30）、`certificateMailEnabled`（默认false）、`certificateMailRecipients`（默认空，最多20个合法邮箱）。启用需 SMTP 配置且连接/鉴权可用；站点时区每天每收件人最多一份汇总，阈值/7天/1天/过期阶段按修订持久去重，失败6小时重试，续期旧提醒失效。邮件无PEM/私钥，不保证SMTP严格恰好一次发送。提醒不写用户公告。
- 操作审计使用系统日志 `module=Certificate`，记录操作者、ID、修订、结果，无秘密；保留期限与日志完整性限制沿用系统日志。配置改变可能触发现有 Sing-box 重启流程；未增加 WS/HTTP 消息字段或真实 TLS 握手。

#### 上游订阅与节点管理 (`/admin/upstream`)
- `GET /admin/upstream?page&pageSize&search&status`：真实分页来源列表；URL/Header 掩码，content 不返回，提供 hasContent。`format` 是配置，`detectedFormat` 为最近检测结果；`lastSyncAt` 与 `lastSuccessAt` 分离；用量字节值为十进制字符串或 null，未知不等于无限。
- `GET /admin/upstream/:id`：管理员按需读取详情 `{ subscription }`，详情含解密后的 URL、自定义 Header 和 content；普通用户不能调用。
- `POST /admin/upstream`：创建源 `{ name, sourceType?, format?, url?, content?, customHeaders?, autoUpdate?, updateIntervalMins?, status? }`；缺省 sourceType=URL 仍需有效 URL；TEXT 需非空配置；Header 值必须为字符串，更新间隔 10~43200 分钟。status 默认 ACTIVE，启用源创建后异步首次同步，DISABLED 不触发拉取。
- `PUT /admin/upstream/:id`：按合并后来源类型验证。TEXT 未提交 content 则保持原文，不接受空文本替换；可切换 ACTIVE/DISABLED。状态变化提交后清配置缓存，源禁用立即停止其直发与中继，重新启用不复活此前自动禁用的线路。
- `DELETE /admin/upstream/:id`：显式删除源并级联删除节点，在事务中停用关联 Line、清空引用，提交后通知 Agent。
- `POST /admin/upstream/:id/sync`：同源串行完整同步，响应提供 `success,nodeCount,format,created,updated,missing,diagnostics{recognized,duplicates,skipped},userInfo`；元信息字节值字符串化。网络/解析失败保留 last-good，不以部分结果删除节点；歧义身份拒绝提交；节点缺失保留引用并停用关联线路，重现不自动启用。AUTO 不写成固定格式，参数变化提交后刷新 WS/HTTP 配置。
- `POST /admin/upstream/probe-all?subscriptionId`：创建全量匹配资源的普通延迟测试任务，响应 HTTP 202 `{taskId,state,total}`；body 可省略，旧 policy 字段仅兼容接收，不改变日常路径。subscriptionId 经 UUID 校验，单任务超过 10000 个资源明确拒绝，不静默截断。
- `GET /admin/upstream/nodes?page&pageSize&subscriptionId&search&protocolType&tag&status&presenceStatus&probeStatus`：真实服务端分页、tag 与连通性状态（probeStatus=SUCCESS|FAILED|UNTESTED）、存续状态（presenceStatus=PRESENT|MISSING）多维筛选，total 为筛选总数；返回 presenceStatus/sourceKey/关联线路等安全摘要，不包含 params/rawConfigJson。旧 isDirectSub 参数不支持。
- `PUT /admin/upstream/nodes/:nodeId/status`：DTO 验证 `{ status: 'ACTIVE'|'DISABLED' }`；禁用节点停用关联线路并刷新配置。
- `POST /admin/upstream/nodes/:nodeId/probe`：同样返回 HTTP 202 普通延迟任务，不返回同步 TCP 值。Master 使用独立 Mihomo 和真实上游凭据访问目标；能力不支持或运行环境不可用明确返回 UNSUPPORTED/ENVIRONMENT_UNAVAILABLE，不自动禁用节点。
- `GET /admin/upstream/nodes/export?nodeIds&subscriptionId&format=uri|json`：管理员导出明确的规范化 URI 或 Sing-box outbound JSON；通过同一连接编译器保留 TLS/Reality/Transport/plugin，不能表示的协议组合报明确错误，不以含有 `://` 的任意 JSON 当原始 URI。
- `GET /admin/upstream/:id/sync-status`：返回 QUEUED/FETCHING/PARSING/COMMITTING/IDLE 阶段及最近同步/成功时间、状态和脱敏诊断；不返回连接秘密。
- **BREAKING CHANGE**：删除 `/nodes/:nodeId/direct-sub`、isDirectSub 字段和 fingerprint。直接分发通过 EXTERNAL Line 授权；不提供旧接口、转换或旧数据回填。

#### 统一延迟测试任务 (`/admin/probe-tasks`)

- `GET /admin/probe-tasks/:taskId`：状态 QUEUED/RUNNING/COMPLETED/CANCELED/FAILED、total/completed/success/failed/skipped、阶段及时间；任务状态内存保留，完成 15 分钟后过期，重启后不可恢复。
- `GET /admin/probe-tasks/:taskId/results?page&pageSize`：分页安全结果，pageSize 1~200。日常结果为 schemaVersion=2、measurement=MIHOMO_URL_TEST、perspective=MASTER；保留 subjectType/id、status/errorCode、实际 engine/version、fallbackReason（恒 null）、mihomoCompatibility、routeKind、targetId/targetHost、testedAt/durationMs/latencyMs、configHash/applied 元信息。不含连接参数、凭据、控制 Secret 或原始日志；前端只展示延迟/状态/目标/时间，不展示内核、版本、兼容性、回退策略或模式切换。
- `DELETE /admin/probe-tasks/:taskId`：幂等请求取消；完成态保持不变。关闭前端窗口只停止轮询，不自动取消服务器任务。
- `GET /admin/client-kernels/status`：管理员查看 Mihomo/Sing-box 可执行性、版本及兼容依赖画像，不输出秘密。
- 状态 SUCCESS/TIMEOUT/ERROR/UNSUPPORTED/ENVIRONMENT_UNAVAILABLE/CANCELED/STALE/SKIPPED 分开；失败延迟为 null，环境或取消不更改业务启停。资源配置/关联状态变更后旧结果 STALE，不能覆盖新配置。单资源重复任务去重，最多 20 个等待任务、单管理员 2 活跃任务、全局 4 连接/2 内核进程；任务 30 分钟截止，结果分页。
- 日常固定 Mihomo 1.19.30 内部 Proxy.URLTest（`/proxies/<name>/delay`）且 unified-delay=true；优先显示预热后第二次 HEAD 耗时，第二次请求失败时沿用内核自身语义，不平均或挑最小值。不支持组合返回 UNSUPPORTED，超时/鉴权/配置/环境失败不回退到 Sing-box、严格方法或 TCP 数字；旧 policy/回退设置不改变日常路径。
- 延迟不是带宽/丢包/ICMP RTT，也不承诺严格 HTTP 状态核验；固定版本 expected 参数不能拒绝所有非预期状态。默认 HTTPS generate_204、新安装超时 10000 ms，已有显式配置保留。目标仍做格式/公网解析前检，节点端点仍受控；按维护者批准，目标域名允许代理侧解析，不承诺实际目标 IP 与前检相同。保留 HTTPS 证书校验，不以 IP 替换原 URL，不跟随重定向（内核固定版本语义）。
- 内部保留 schemaVersion=1 / PROXY_HTTP_DELAY 的严格 CONNECT/TLS/GET 方法及能力白名单兼容分支，本次无公开调试入口。历史 lastProbeJson 自动转存 lastDebugProbeJson、当前延迟摘要清空；旧严格/TCP 值不冒充新延迟。任务去重、提交序列与写回字段按 measurement 隔离；资源配置变化/取消/权限/启停规则保持不变。


#### 系统设置
- 订阅邮件提醒设置：`trafficWarningMailEnabled`（默认 `false`）、`trafficWarningThresholds`（默认 `[80,95,100]`，1~100 最多 5 档）、`subscriptionExpiryMailEnabled`（默认 `false`）、`subscriptionExpiryReminderDays`（默认 `[7,3,1,0]`，0~90 最多 5 档）。启用任一提醒或修改启用状态下的 SMTP 连接配置时，服务端必须验证 SMTP 可用。提醒只发送给启用了偏好、邮箱已验证且账号启用的用户（含管理员），每周期只发送当前最高流量档或最紧迫到期档；管理员实际修改配额/已用流量/套餐后流量预警版本递增，可重新触发同档位提醒，发送失败 6 小时后重试；不新增投递记录管理 API。
- `GET /admin/settings`：读取全量设置。⭐ 响应包含 `docs/DATA_MODELS.md` §SystemSetting 列出的全部强类型字段（含 SMTP、邮箱验证、CAPTCHA、统一时区 `systemTimezone`、速率色彩阶梯 `speedLimitColorTiers` 与单位换算 `speedLimitUnitConversionEnabled`、存储日志策略、结构化公告列表 `siteAnnouncementsJson`、首页配置 `landingEnabled` / `landingHero*` / `landingShow*` / `landingCustom*Json`、多设备限制 `deviceLimitEnabled`（默认 `true`）与在线活跃窗口 `deviceOnlineWindowSecs`（默认 60 秒）等）；`smtpPass` 与 `turnstileSecretKey` 有值时均返回 `********`。存储日志策略包括 `trafficHourlyRetentionDays`（默认 90）、`nodeRateRetentionDays`（默认 30）、`logsRetentionDays`（默认 7）、`logsMaxCount`（默认 100000）、`logsMinIngestLevel`（默认 `INFO`）、`agentLogMaxSizeMb`（默认 50）和 `agentLogMaxFiles`（默认 5）。
- `GET /system/public-info`：公开系统设置端点（无需鉴权）。⭐ 返回前端公共消费字段（站点品牌、Logo、公告 `siteAnnouncement` 与结构化公告列表 `siteAnnouncementsJson`、客服、注册开关、密码复杂度策略、公共订阅与基准地址、短链接开关、时区、首页配置 `landingEnabled` / `landingHeroBadge` / `landingHeroTitle` / `landingHeroSubtitle` / `landingShowFeatures` / `landingShowPlans` / `landingShowFaq` / `landingCustomFeaturesJson` / `landingCustomFaqJson` 等）。
- `PUT /admin/settings`：部分更新。⭐ 请求任意子集，服务端校验范围、URL、邮箱、UUID、数组、速率阶梯色阶对象、探针对象、IANA 时区合法性以及 `deviceOnlineWindowSecs`（15~600 秒）；`deviceLimitEnabled` 控制自动上限执行，关闭时仍允许手动踢设备。敏感字段提交 `********` 表示保留当前密钥，响应返回更新后全量脱敏设置。保存 `siteAnnouncementsJson` 时自动保持向下兼容的 `siteAnnouncement` 字段同步。
- `POST /admin/settings/reset`：恢复默认设置。⭐ 请求 `{ keys?: string[] }`；省略 `keys` 时删除全部设置覆盖值，传入指定键时仅重置对应设置。
- `POST /admin/settings/smtp/test`：管理员测试 SMTP。⭐ 请求 `{ email }`；服务端先验证 SMTP 连接，再向目标邮箱发送测试邮件，成功响应 `{ success: true, messageId?, durationMs? }`，失败返回 400。

#### 卡密管理
- `GET /admin/redeem-codes/categories`：查询卡密分类及奖励、标签、购买身份累计上限、启用状态和卡片数量。默认上限为 1，`limitPerIdentity: null` 表示不限；标签不参与额度计算。
- `POST /admin/redeem-codes/categories`、`PATCH /admin/redeem-codes/categories/:id`：创建/编辑余额或套餐奖励分类；可设置标签、正整数额度或不限以及归档状态。归档分类禁止新生成，但不会影响已生成卡密的快照奖励与兑换。
- `GET /admin/redeem-codes?page&pageSize&search&status&categoryId&deletedOnly`：分页查询，支持四态筛选、卡密模糊搜索、分类筛选和已删除视图（`deletedOnly=true`）；默认排除软删除记录。列表项附带兑换人及分类信息。
- `GET /admin/redeem-codes/stats?categoryId&deletedOnly`：按分类/删除视图汇总；响应 `{ total, totalAmount, byStatus }`，状态四态互斥，过期态为读取时派生。
- `GET /admin/redeem-codes/export?format=csv|txt&status&search&categoryId&deletedOnly`：按对应筛选条件导出，默认排除软删除记录，单次最多 10000 条；CSV 为审计字段，TXT 为卡密行。
- `POST /admin/redeem-codes/batch`：批量生成高强度卡密，请求 `{ count, categoryId?, amount?, prefix?, expiresAt?, note? }`。新管理端必须选分类，卡密保存该时点余额或完整套餐权益快照；旧接口可不传分类并使用不限额历史分类，`amount` 为兼容旧调用的分单位金额。生成写入采用单事务 `createMany`。
- `POST /admin/redeem-codes/batch-revoke`：批量作废未使用卡密。请求 `{ ids[] }`（最多 500 个 UUID）；仅 `UNUSED` 状态会被作废，响应 `{ requested, revoked, skipped }`。
- `POST /admin/redeem-codes/batch-delete` 与 `DELETE /admin/redeem-codes/:id`：软删除/隐藏卡密，不改变卡密状态和兑换能力；批量请求 `{ ids[] }`，响应包含 requested/deleted/skipped。
- `POST /admin/redeem-codes/:id/restore`：恢复已软删除卡密到默认视图，不改变核销状态。
- `POST /admin/redeem-codes/cleanup`：软删除超过保留期（默认 30 天）的过期且未使用卡密，不做物理删除；响应 `{ deleted, retentionDays }`。
- `POST /admin/redeem-codes/:id/revoke`：作废未使用卡密。已兑换或已作废卡密返回 409。
- **审计与限流**：分类管理、批量生成、作废、软删除/恢复与清理均写系统日志（`module=REDEEM_CODE`，含操作者与必要 ID/计数，不含卡密明文）；用户兑换按用户限流（默认 5 次/分钟）。

#### 直连代理池管理（v0.9.0，完整规约见 §5）
- `GET /admin/proxy-pool/overview`：代理池总览，返回凭据规模/累计流量、endpointCount/endpoints和nodeCapacities（used/limit/excluded），详见§5。⭐
- `GET /admin/proxy-pool/keys?page&pageSize&search&userId&isActive&sortBy`：分页检索全部用户的直连代理凭据。⭐ 列表项附带 `user{ id, email, uid, isActive }`。
- `POST /admin/proxy-pool/keys/:id/active`：管理员启用/停用指定凭据。⭐ 请求 `{ isActive }`；变更后立即重下发在线节点配置。
- `DELETE /admin/proxy-pool/keys/:id`：强制删除指定凭据。⭐

#### 套餐管理
- `GET /admin/plans?page&pageSize&search&isPublic`：分页查询套餐。⭐
- `GET /admin/plans/:id`：查询套餐详情。⭐
- `GET /admin/plans/:id/nodes`：兼容路径，按套餐规则计算当前可用线路。⭐
- `GET /admin/plans/:id/lines`：按套餐规则计算当前可用公开线路。控制平面与数据平面解耦：订阅与套餐线路下发以线路自身的启用状态（status=ACTIVE）及中继目标状态为基准，不与节点 Agent 的心跳在线状态强绑定；线路实际可用性交由客户端本地测速（url-test/fallback）自适应决策。⭐
- `POST /admin/plans`：创建套餐。⭐ 请求 `{ name, description?, price?, durationDays, trafficLimitBytes, trafficResetMode?: "NONE"|"CALENDAR_MONTH"|"SUBSCRIPTION_CYCLE", lineMatchMode?, lineTags?, lineIds?, templateId?, isPublic?, sortOrder?, purchaseLimitPerUser?, allowRenewal?, deviceLimit?(0..1000，0=不限) }`；API 的 `price` 使用元且最多两位小数，服务端按分存储。`price=0` 且未显式配置时，默认每人限购 1 次且不可续费；付费套餐默认不限购且允许续费。
- `PATCH /admin/plans/:id`：部分更新套餐，`price` 使用元输入并转换为分保存，支持 `trafficResetMode`、`purchaseLimitPerUser`、`allowRenewal` 与 `deviceLimit`（0~1000，0=不限）。⭐ 改价为 0 且未显式覆盖时自动采用免费安全默认，改价为正数时恢复不限购且允许续费。
- `DELETE /admin/plans/:id`：删除未被订阅或购买台账使用的套餐；已有订阅或购买记录时应改为 `isPublic=false` 下架。⭐

#### 订阅模板管理
- 主控 JSON 与 URL-encoded 请求体上限为 `2 MiB`；超出上限在进入 Controller 前返回 HTTP `413 Payload Too Large`。订阅模板的策略组、规则集、DNS 与 YAML/JSON 覆写会合并在同一请求中，编辑大文本时应控制在该上限内。
- **DNS 配置契约与多服务器构建**：`dnsConfig` 采用语义化结构 `{ enable?, fakeIp?, ipv6?, directDns?: string[], proxyDns?: string[] }`。在 Clash Meta 构建中映射为 nameserver、fallback 与 fallback-filter；在 Sing-box 1.12+ 构建中对齐官方最新规范，通过智能协议识别将所有地址解析为强类型服务器（支持 UDP、DoH、DoT、DoQ、H3、local 并提取端口与 path），首位默认解析器为 `dns_direct`，Fake-IP 采用新型 `{ type: "fakeip", tag: "dns_fakeip", inet4_range, inet6_range }` 结构，并在 `route` 顶层配置中注入 `default_domain_resolver: "dns_direct"`，彻底杜绝备用 DNS 丢弃与内核兼容报错。
- **客户端顶层覆写**：`customInjectYaml` 与 `customInjectJson` 在服务端经 YAML/JSON 严格对象语法校验；在客户端订阅编译时分别与生成的 Clash YAML 及 Sing-box JSON 执行顶层深度合并 (deepMerge)。
- `GET /admin/subscription-templates`：查询模板列表及被套餐引用数量，包含 `isDefault` / `isBuiltin` 标记。⭐
- `GET /admin/subscription-templates/default`：查询全局默认模板。⭐
- `GET /admin/subscription-templates/:id`：查询模板详情。⭐
- `POST /admin/subscription-templates`：创建模板。⭐ 请求含 `proxyGroups?`（支持 `all` 动态节点展开、`DIRECT`/`REJECT` 与策略组引用）、`ruleSets?`、`dnsConfig?`、`customInjectYaml?`、`customInjectJson?`、`isDefault?`。
- `PATCH /admin/subscription-templates/:id`：部分更新模板；YAML/JSON 覆写在服务端校验语法。⭐
  - 创建、更新、读取、复制和预览均支持 `validationConfig` 对象，独立持久化且不注入客户端配置。`checks` 中 `duplicate/shadow/catchAll/groups/dnsOverride/dnsRouting/broadKeyword/healthCheck/coverage` 可分别设 `off|info|warning|error`；默认 duplicate/healthCheck/coverage 为 info、groups 为 error，其余 warning。
  - `fixes:{deduplicate?:boolean,aliases?:boolean}` 默认均 true，仅允许生成修复候选。`ignoredDomains` 为最多 500 个完整域名的精确覆盖诊断例外；`maxDiagnostics` 1–1000 默认 200；`keywordMinLength` 1–32 默认 5；`maxTestInterval` 30–86400 秒默认 600。
  - `saveGate:off|error|warning` 默认 off；开启时按**模板源**诊断计数拒绝保存（warning 包括 error），HTTP 400 返回 analysis。PATCH 先合并存量模板与策略；基础结构错误和未知策略/规则类型始终拒绝。最终覆写、动态节点引用和内核结果不属于源规则保存门禁，须查看预览。
- `POST /admin/subscription-templates/preview`：请求 `{ format:'clash'|'singbox',template:{proxyGroups?,ruleSets?,dnsConfig?,customInjectYaml?,customInjectJson?} }`；Clash 默认只执行 Mihomo 验证，Sing-box JSON 执行明确兼容验证，不再无条件同时生成和校验两种格式。响应 `{format,content,stats,warnings,kernelCheck}`；kernelCheck 含 engine/engineVersion、status=PASSED/FAILED/UNAVAILABLE/UNSUPPORTED/EXTERNAL_RESOURCES_REQUIRED、executed、scope=FULL/PARTIAL、diagnostics。内核缺失不能 passed，缺 GeoIP/provider/本地证书等依赖明确报资源要求，不通过替换规则假装完整配置已验证。旧 singboxCheck/mihomoCheck 字段删除。
  - 兼容新增 `resourceRequirements?: [{kind,location,state,reasonCode,actionCode,references}]`、`resourceRequirementsTruncated?: number`。kind 为 `GEOIP/GEOSITE/RULE_PROVIDER/PROXY_PROVIDER/RULE_SET/CERTIFICATE/EXTERNAL_FILE/REMOTE_RESOURCE`；state 为 `AVAILABLE/MISSING/UNREADABLE/INVALID/UNSUPPORTED/REMOTE_DISABLED`；actionCode 为 `NONE/PREPARE_RESOURCE/FIX_RESOURCE/CHECK_CLIENT`。location 仅包含结构位置（如 `rules[0]`、`rule-providers[0]`），不返回动态资源名、URL、凭据或宿主路径；同一文件依赖去重并记录引用次数，最多返回 50 项，截断不影响全量阻断判断。
  - `diagnostics: string[]` 保持兼容：解析错误 `INVALID_CONFIG`；内核不可用 `KERNEL_UNAVAILABLE`；原生拒绝 `NATIVE_CONFIG_CHECK_FAILED`；启动/执行环境故障 `KERNEL_EXECUTION_UNAVAILABLE`；超时 `KERNEL_TIMEOUT`；取消 `KERNEL_CANCELED`；暂存失败 `RESOURCE_PREPARATION_FAILED`。不返回原始内核输出。只有实际启动的配置检查才设置 executed=true；PASSED + executed=true + FULL 只表示原生配置检查成功，不是节点连通性实测。
  - 资源分析按所选内核识别规则、DNS 等依赖；Mihomo 支持固定地理资源、inline provider 和受控 domain/ipcidr YAML/text 本地 provider；Sing-box 支持 inline rule-set。缺失/损坏资源、远程 provider、自定义地理下载源及不支持的本地文件保持 EXTERNAL_RESOURCES_REQUIRED，且 executed=false；预览阶段不下载资源、不改写业务规则、不因另一内核能力而回退。旧响应缺少新增字段时前端仍以现有字段展示。
- `POST /admin/subscription-templates/:id/duplicate`：复制模板并命名为 `${name} (副本)`；副本重置 `isDefault=false` 与 `isBuiltin=false`。⭐
  - 预览响应兼容新增 `analysis:{scope:'STATIC',diagnostics:[{code,reason,severity,location,related?,value?,target?,previousTarget?}],counts:{error,warning,info},truncated,enabledChecks,analyzedRules}` 和 `repair:{template,changes:[{location,before,after}]}`。统计包含截断条目，位置区分模板源与 effective 最终配置；诊断与原生内核验证分别展示，不代表连通性、DNS 无污染或业务解锁。
  - 修复只规范已有编译器支持的等价类型别名、删除同一规则块内完全相同条目，不改顺序/目标/DNS。预览无落库副作用且 content 仍为原草稿输出，应用候选到编辑器后重新验证，正常保存才写库，可撤销。
  - 资源边界：最多 500 个策略组、10000 个规则块、50000 个规则值，关键词覆盖最多 200 万次比较，超限明确提示范围。精确域名/后缀/关键词按顺序分析；进程、IP、GeoIP/Geosite、远程规则集不静态断言完全覆盖。Clash 覆写 rules 另行分析；复杂逻辑与 Sing-box 覆写 route 只做有限分析并保留内核验证。预览使用当前可用线路，空时使用示例节点，引用诊断属于本次上下文。
- `DELETE /admin/subscription-templates/:id`：删除非默认、非内嵌且未被套餐使用的模板；内嵌默认模板只能通过 `PATCH` 修改，删除返回 `409`。⭐

#### 订阅管控
- `GET /admin/subscriptions?page&pageSize&search&status&planId`：分页查询订阅。⭐ 保留为兼容接口；管理端主入口已融合至 `/admin/users`。
- `GET /admin/subscriptions/:id`：查询订阅详情。⭐
- `POST /admin/subscriptions/users/:userId`：为尚无订阅的用户绑定套餐。⭐ 请求字段同管理员订阅调整接口，必须提供 `planId`；已有订阅时按更新语义处理。管理员发放可突破用户限购上限，但每次变更套餐仍写入 `ADMIN` 来源购买台账。支持 `extraLineIds?: UUID[]` 全量设置用户额外线路授权，空数组表示清空。
- `PATCH /admin/subscriptions/:id`：管理员全量调整订阅。⭐ 支持 `planId`、`status`、`trafficLimitBytes`、`trafficUsedBytes`、`expireAt`、`addDays`、`extraLineIds`；变更套餐时管理员可破例但必须记录 `ADMIN` 购买台账；传 `planId: null` 会删除订阅实例，购买台账保留，用户回到无套餐状态并使旧订阅 Token 失效，但不会删除用户额外线路授权。
- `POST /admin/subscriptions/:id/reset-token`：重置指定用户订阅 Token。⭐

#### 帮助中心与文档管理 (`/admin/help/articles`)
- `GET /admin/help/articles?search&platform&locale&isPublished`：管理员获取全量帮助文档列表（包含未发布草稿）。⭐ 支持按标题/别名关键词模糊搜索、平台、语言和发布状态筛选；响应按 `sortOrder` 升序及 `createdAt` 降序返回。
- `GET /admin/help/articles/:id`：管理员获取单篇文档详情。⭐ 返回未经变量插值的原始 Markdown 内容，便于后台在线编辑。
- `POST /admin/help/articles`：创建帮助文档。⭐ 请求 `{ slug, title, platform, clientName?, icon?, summary?, content, sortOrder?, isPublished?, locale? }`；`slug` 全局唯一，冲突返回 409。
- `PATCH /admin/help/articles/:id`：修改帮助文档。⭐ 请求更新字段子集；若修改 `slug` 发生冲突返回 409。
- `DELETE /admin/help/articles/:id`：删除帮助文档。⭐
- `POST /admin/help/articles/reset-defaults`：一键重置为官方预置文档。⭐ 请求 `{ overwriteExisting?: boolean }`；默认仅增补缺失文档，`overwriteExisting=true` 时将官方预置文档的标题、正文、排序和平台全量覆盖恢复。

#### 系统日志管理 (`/logs`)
- `GET /logs?page&pageSize&level&source&nodeId&module&traceId&keyword&startTime&endTime`：管理员分页多维查询系统日志。⭐ 支持日志级别（DEBUG/INFO/WARN/ERROR）、来源端（SERVER/WEB/AGENT/SINGBOX）、关联 VPS 节点 UUID、模块、全链路 TraceId 与关键词检索（message/module/traceId/metadata）；返回统一分页结构 `{ items: SystemLog[], total, page, pageSize, totalPages }`。服务端拦截器对常规的日志自查读取请求（状态码 `< 400`）静默放行，避免产生自循环 HTTP 访问日志。
- `GET /logs/metrics?hours=24&level&source&nodeId&module&traceId&keyword&startTime&endTime`：管理员获取同款过滤下的日志大盘指标与趋势。⭐ 响应保留 `totalLogs`、`errorCount24h`、`warnCount24h`、`avgLatencyMs` 和 `trend`，加性提供 `sampled`、`sampleLimit`、`ingestion`；带 24h 的历史字段名称保持兼容，实际按所选范围统计，HTTP 耗时不代表代理延迟。
- `POST /logs/stream-ticket` 与 `GET /logs/stream-ticket`：管理员创建一次性、60 秒有效的 SSE 实时推流票据（双通道兼容）。⭐
- `GET /logs/stream?ticket=<ONE_TIME_TICKET>&level&source&nodeId&module&traceId&userId&keyword&startTime&endTime`：SSE (Server-Sent Events) 实时推流通道（Live Tail）。⭐ 票据只允许消费一次且不得替代长期 JWT；推流使用同款字段过滤，不保证重放或持久化成功。
- `POST /logs/frontend`：前端批量上报异常与关键操作日志。⭐ 无需管理员鉴权（`@Public()`）；请求 `{ logs: [{ level, module, message, traceId?, metadata? }] }`；服务端自动补齐 Client IP、User Agent 与当前登录用户 ID，深度脱敏后缓冲入库并广播至 SSE 监听端。
- `POST /admin/telemetry/cleanup/preview`：管理员预览历史观测数据清理。⭐ 请求 `{ targets: [{ kind: "trafficHourly"|"nodeRate"|"systemLog"|"legacyTraffic", mode: "retention"|"before"|"range"|"count"|"all", before?, from?, to?, keepLatest? }] }`；每类返回匹配数、估算字节、最早/最新时间、实际条件和当前策略，不执行删除。
- `POST /admin/telemetry/cleanup`：管理员执行历史观测数据清理。⭐ 必须提交固定确认短语 `{ confirmationPhrase: "CLEAR_HISTORY" }`，服务端按目标逐表执行并返回 `SUCCEEDED`、`PARTIAL` 或 `FAILED` 及每类匹配/删除数、耗时和错误；执行完毕后自动执行 WAL 截断与 `VACUUM` 物理收缩磁盘空间并返回 `vacuum` 释放详情；完成后追加不可被本次清空删除的 `TelemetryCleanup` 审计日志。清理只触及四类观测数据，不修改额度、订阅用量、流量游标、节点实时状态或计费数据。
- `GET /admin/telemetry/cleanup/database-stats`：管理员获取 SQLite 数据库物理文件尺寸。⭐ 返回主业务库（`riri.db`）与观测库（`telemetry.db`）的主文件、WAL 与 SHM 尺寸及合计占用 `{ databases: [{ target, path, size, walSize, shmSize, totalSize }], totalBytes }`。
- `POST /admin/telemetry/cleanup/vacuum`：管理员手动触发数据库碎片整理与空间收缩（VACUUM）。⭐ 可选指定 `{ targets?: ("main"|"telemetry")[] }`（默认全量）；依次执行 `PRAGMA wal_checkpoint(TRUNCATE)` 与 `VACUUM`，向操作系统归还物理磁盘空间；返回 `{ results: [{ target, path, bytesBefore, bytesAfter, reclaimedBytes }], totalReclaimedBytes, completedAt }`。
- `DELETE /logs?retentionDays&maxRecords`：旧版系统日志清理兼容接口。⭐ 新管理端统一使用上述遥测清理接口；后台每小时根据 `logsRetentionDays` 与 `logsMaxCount` 清理系统日志，手动清空使用 `mode=all`，不再用 `retentionDays=0` 表示清空。
- `GET /logs/export?format=json|csv|bundle&level&source&nodeId&module&traceId&keyword&startTime&endTime`：管理员按当前过滤条件导出日志文件。⭐ 单次最多导出 5000 条；JSON 保持数组、CSV 防公式注入，bundle 提供诊断 manifest 与节点白名单上下文，详见日志可信度扩展。

#### 邮件发送日志契约（SERVER / Mail）

邮件发送复用现有 `/logs` 查询、导出与 SSE，不新增 API、数据表、迁移、页面或依赖。五个既有入口统一由 `MailService` 记录：验证码（`REGISTER`、`CHANGE_EMAIL`、`VERIFY_CURRENT_EMAIL`、`RESET_PASSWORD`）、流量预警、套餐到期、证书到期汇总、SMTP 测试。每次实际发信调用只产生一条终态事件（包含配置检查或测试连接阶段失败），通过服务端专用白名单入口 `SystemLogsService.enqueueMail` 写入；未触发发信的去重、冷却、资格过滤不伪造发送结果。

| 事件 | source / module | level | 含义 |
| :--- | :--- | :--- | :--- |
| `MAIL_SEND_ACCEPTED` | `SERVER / Mail` | `INFO` | SMTP 服务器已接受此次提交；不代表邮件已投递至收件箱 |
| `MAIL_SEND_FAILED` | `SERVER / Mail` | `ERROR` | 本次调用在配置、连接验证或发送阶段失败 |
| `MAIL_SWEEP_FAILED` | `SERVER / Mail` | `ERROR` | 提醒巡检自身异常（如读取配置、查询或更新台账失败），不是再次记录同一发信失败 |

`metadata` 采用下列白名单；按阶段与实际结果填写，未获得的 SMTP 返回字段不伪造，关联字段仅在已有业务上下文时提供：

| 字段 | 契约 |
| :--- | :--- |
| `event` | 上表事件名 |
| `operationId` | 每次调用生成的关联标识，同时写入日志顶层 `traceId`，可用既有 `traceId` 查询 |
| `mailType`、`action` | 邮件业务类型；验证码的 `action` 区分上述四种用途 |
| `to`、`from`、`subject` | 实际收件人、发件人、主题；业务邮箱和主题保留明文 |
| `smtpHost`、`smtpPort`、`smtpSecure` | SMTP 主机、端口、连接加密配置；域名/IP 保留明文，不采集 SMTP AUTH 账号对象或密码 |
| `durationMs` | 本次调用耗时，单位毫秒 |
| `messageId`、`smtpResponse`、`accepted`、`rejected` | SMTP 返回的消息标识、响应及接受/拒绝收件人摘要；仅表示 SMTP 提交结果 |
| `stage` | `CONFIG`：加载/检查配置及准备发送；`VERIFY`：SMTP 测试的连接/鉴权验证；`SEND`：调用 SMTP 发送；`SWEEP`：提醒巡检自身异常 |
| `error` | 仅收集 `name`、`message`、`code`、`responseCode`、`command`、`response`；保留 SMTP 诊断中的业务邮箱/域名/IP，剔除嵌入的凭据，不透传完整异常、transport 或配置对象 |
| `userId`、`subscriptionId`、`deliveryId` | 已知用户、订阅与既有投递台账关联；重试使用新的 `operationId`，同一投递保留 `deliveryId` |
| `certificateIds`、`certificateRevisions`、`certificateCount` | 证书汇总的证书、修订与数量关联；不包含 PEM 或私钥 |

仅专用入口的白名单业务字段允许明文。邮件正文（text/html）、验证码、密码及 AUTH 凭据不采集；诊断字符串仍须剔除秘密，禁止直接序列化邮件、配置或异常对象。普通 `enqueue` 的 mask 规则不变，前端/Agent 上报不能通过填写 `module=Mail`、`event` 或任意 metadata 获得此例外。metadata 序列化后的 UTF-8 大小仍限 16 KiB；超限保留可关联的 identity summary（事件、操作、类型、阶段及已有业务关联/数量等）并标记 `truncated: true`，不保存完整大对象，也不把整条日志丢弃。

业务 AUTH 审计（验证码用途、认证成功/失败等）保留；调用方不重复写入同一 `MAIL_SEND_FAILED`。巡检失败使用 `MAIL_SWEEP_FAILED` / `stage=SWEEP`，区分发信与巡检故障。SMTP 已接受后，投递台账或证书日限额事务写入失败也须记录该事件并携带业务关联，不得将其当作已记录的发信失败而静默忽略；原 `MAIL_SEND_ACCEPTED` 仍表示 SMTP 接受事实。保存系统设置时的 SMTP `verify()` 仍归既有 HTTP 日志，不产生邮件发送事件；显式 SMTP 测试则包含 VERIFY 与实际发送，并最终只记一条发送终态。

日志沿用 `logsMinIngestLevel`（默认 INFO）、5000 条/8 MiB 有界队列、单批 500 条、最多 3 次写库尝试及现有保留/数量清理策略；不绕过门槛、不增加专用保留期。SSE 为 best effort，实时可见不保证落库，日志被过滤/丢失不等于邮件没有发送，也不影响原业务调用的成功/失败语义。

#### HTTP 请求日志智能降噪与采集门槛
1. **高频探针与轮询降噪**：`HttpLoggingInterceptor` 对状态码 `< 400` 的常规成功请求静默跳过，不写入 `SystemLog`，包含：
   - 存活探针：`/health`、`/ping`、`/api/v1/health`、`/api/v1/ping`
   - Agent 轮询：`/api/v1/agent/poll`、`/agent/poll`
   - 客户端订阅拉取：`/sub/*`、`/api/v1/sub/*`
   - 线路测速探针：`/api/v1/admin/lines/speedtest*`、`/api/v1/lines/speedtest*`
   - 静态忽略端点：`/api/v1/logs/stream`、`/api/v1/logs/frontend`、`/api/docs`
   - 任何端点在状态码 `>= 400`（如 401 未鉴权、404 凭据失效、500 内部异常）时纳入错误采集，不因成功请求降噪规则被跳过；仍受最低级别、内存容量、重试和保留策略约束，不承诺零丢失。
2. **动态采集门槛（`logsMinIngestLevel`）**：支持在系统设置中配置最低采集级别（`DEBUG` / `INFO` / `WARN` / `ERROR`，默认 `INFO`），低于门槛的日志在入口即被抛弃，避免不必要的 SQLite I/O 与内存开销。
3. **流量时序小时桶聚合与自动淘汰**：
   - Agent 心跳上报的秒级流量数据在网关内存中经 `TrafficHourlyMetricBuffer` 聚合为小时时序桶（`TrafficHourlyMetric`），每 10~15 秒微批 Upsert 入库，彻底消除秒级 raw `TrafficLog` 插入；
   - 核心计费与限额熔断保持 0 延迟实时生效（在心跳主事务中原子更新 `User`/`Subscription` 并实时吊销超额凭据）；
   - `TrafficCleanupService` 后台定时自动清理超期 90 天的小时桶时序记录与超期 7 天的旧 TrafficLog 记录。

### 1.4 系统模块 (`/system`)
- `GET /system/version`：返回主控版本、Agent 独立版本与推荐镜像（`{ version, agentVersion, agentImage }`，见 `docs/VERSIONING.md` §3）。⭐
  - `dev-e2e` 自启实例额外用 `X-Riricloud-E2e-Instance` 响应头核对 Vite 代理目标；该标识不属于生产 API 或鉴权契约。
- `GET /system/public-info`：站点公开信息。⭐ 响应 `{ siteName, siteDescription, logoUrl, faviconUrl, siteAnnouncement, siteAnnouncementsJson, footerCopyright, supportTelegramUrl, supportDiscordUrl, supportEmail, supportCustomUrl, registrationEnabled, passwordMinLength, passwordRequireLowercase, passwordRequireUppercase, passwordRequireDigit, passwordRequireSpecial, publicBaseUrl, subscriptionBaseUrl, subscriptionShortLinksEnabled, systemTimezone, customCss, customHeadHtml, emailVerificationEnabled, enforceEmailVerification, captchaMode, turnstileSiteKey }`；不包含 SMTP 凭据、Turnstile Secret、套餐、JWT、Agent、二进制和探针运维私密参数。`passwordMinLength` 与 `passwordRequire*` 构成公开的密码复杂度策略，供注册/改密等表单前端动态校验与占位提示。`customHeadHtml` 是管理员可信边界配置，可能读取当前面板 JWT；默认 CSP 禁止任意 inline script，管理员只应配置已审计资源。

### 1.5 邮箱验证码与人机验证
- `GET /captcha/local`：生成本地 SVG 图形/算术验证码。⭐ 响应 `{ svg, captchaToken, expiresAt }`；答案、令牌和绑定 IP 仅以 HMAC 保存于 SQLite，`captchaToken` 为不可解码的随机一次性凭据，默认 5 分钟过期，最多 5 次失败并绑定生成时客户端 IP。
- `POST /verification/send-code`：发送邮箱验证码。⭐ 请求 `{ email, action: "REGISTER"|"CHANGE_EMAIL"|"VERIFY_CURRENT_EMAIL"|"RESET_PASSWORD", captchaToken?, captchaAnswer?, turnstileToken? }`；
  - `REGISTER`：需要启用注册邮箱验证；若 CAPTCHA 模式非 `OFF` 须先通过人机验证，再以通用响应隐藏邮箱是否已占用；
  - `CHANGE_EMAIL`：需要用户登录且新邮箱未被其他账号占用；
  - `VERIFY_CURRENT_EMAIL`：需要用户登录且提交的邮箱与当前账号邮箱一致；
  - `RESET_PASSWORD`：未知邮箱也返回相同通用响应，若 CAPTCHA 模式非 `OFF` 须先通过人机验证；
  - 相同邮箱和行为 60 秒内不可重复发送，验证码有效期 5 分钟，错误尝试最多 5 次；验证码只保存带 JWT 密钥域隔离的 HMAC，不写入明文日志或响应。成功响应 `{ sent: true, cooldownSeconds: 60, message }`。

订阅调试：`GET /api/v1/sub/:token?templateId=<UUID>` 可临时指定模板进行渲染，显式 `templateId` 仅用于调试并优先于套餐模板；省略时按套餐模板、系统设置 `defaultTemplateId`、`isDefault=true` 模板的顺序回退。订阅、二进制和含凭据的响应统一设置 `Cache-Control: no-store`、`Pragma: no-cache` 与 `Referrer-Policy: no-referrer`。

认证审计：Master 会为登录、注册、密码重置/修改、注销、账号禁用、验证码发送/消费、CAPTCHA 校验和限流写入脱敏 `AUTH` 事件；事件使用邮箱 HMAC 摘要而非原始邮箱，且不得包含密码、验证码、JWT、Cookie 或完整 token。系统日志仍受统一消息长度、metadata 大小、缓冲区和保留周期约束；服务重启或 SQLite 写入失败时，内存队列中的尚未落库日志可能丢失。

---

## 2. Master-Agent WebSocket (WSS) 通信协议

Agent 与 Master 之间建立全双工长连接，连接地址为：
```
ws(s)://<master-host>/ws/agent
```

Agent 通过握手 Header `X-Agent-Token: <AGENT_TOKEN>` 鉴权；URL 不携带凭据，避免 Token 出现在访问日志、Referer 或浏览器历史中。

### 2.1 基础数据包格式 (JSON Frame)
```json
{
  "type": "MESSAGE_TYPE",
  "data": { ... }
}
```

当前 Master-Agent 协议版本为 **v2**。所有心跳和 HTTP 轮询请求必须携带 `protocolVersion: 2`；Master 拒绝 v1 或缺失版本字段，发布 v0.5.0 时必须先完成所有 Agent 的同步升级，不允许新旧协议混合运行。累计流量字段使用十进制字符串，避免 JavaScript `Number` 的安全整数限制。

### 2.2 消息类型枚举

#### 1. 认证与握手响应 (`auth_result`) —— Master -> Agent
```json
{
  "type": "auth_result",
  "data": {
    "success": true,
    "message": "Node authenticated successfully",
    "nodeId": "node-uuid-xxx",
    "protocolVersion": 2
  }
}
```

#### 2. 配置全量同步 (`config_sync`) —— Master -> Agent
当节点首次连接成功、或主控端发生用户/线路变动时，Master 向 Agent 实时推送最新的 Sing-box 运行配置。
`PROTOCOL_PROXY` 与 `TARGET_LINE` 的跨节点出站使用按源线路和版本隔离的随机中继凭据，不借用普通用户凭据；凭据由 `LineCredentialsService` 生成并以 AES-GCM 保存。落地入站仅增加实际引用它的源线路身份，`TARGET_LINE` 同时保留目标直连线路自身的合法用户。初始化及轮换按维护状态机停用入口、确认落地新版本运行后恢复入口；不再生成全局固定测速或 transit 身份。Master 为普通用户编码 `<email_or_uuid>::<lineId>` 统计标签，按实际线路与倍率累计套餐用量；内部中继统计免计费必须同时匹配上报节点、落地入站线路和凭据哈希，不能仅凭名称前缀判断。`experimental.v2ray_api.stats` 注册当前实际配置的统计身份及入站 Tag；撤销的认证密文清空后可保留历史统计指纹。完整维护契约见 §6。
用户名密码协议不能把含冒号统计标签放进Basic userinfo：普通订阅登录名为riri_login_编码并还原用户/lineId；ProxyKey实际登录为pk_line_编码原始Key/lineId，账号uuid、系统内部凭据与外部直发原用户名不变。两类本地身份都由服务端统一编解码，禁止客户端拼裸统计标签。
Agent 收到后原子落盘（临时文件 + rename），并与最近一次配置做字节比对：内容变化则优雅重启内核使配置生效（sing-box 无原生 reload，重启即热应用）；内容相同且内核存活则跳过，避免无谓重启。
```json
{
  "type": "config_sync",
  "data": {
    "version": 1,
    "userDeviceLimits": { "user@example.com": 2, "user-uuid-1": 2 },
    "singboxLogCaptureLevel": "WARN",
    "agentLogRotation": { "maxSizeMb": 50, "maxFiles": 5 },
    "portSpeedLimits": { "443": 100, "8443": 50 },
    "singboxConfig": {
      "log": { "level": "warn" },
      "inbounds": [
        {
          "type": "vless",
          "tag": "vless-in",
          "listen": "0.0.0.0",
          "listen_port": 443,
          "users": [
            { "uuid": "user-uuid-1", "flow": "xtls-rprx-vision", "name": "user1@domain.com" },
            { "uuid": "user-uuid-2", "flow": "xtls-rprx-vision", "name": "user2@domain.com" }
          ],
          "tls": {
            "enabled": true,
            "server_name": "www.apple.com",
            "reality": {
              "enabled": true,
              "handshake": { "server": "www.apple.com", "server_port": 443 },
              "private_key": "...",
              "short_id": ["0123456789abcdef"]
            }
          }
        },
        {
          "type": "hysteria2",
          "tag": "hy2-in",
          "listen": "0.0.0.0",
          "listen_port": 8443,
          "up_mbps": 100,
          "down_mbps": 500,
          "users": [{ "name": "user1@domain.com", "password": "..." }],
          "tls": { "enabled": true, "server_name": "hy.example.com", "alpn": ["h3"], "certificate_path": "/etc/riricloud/cert.pem", "key_path": "/etc/riricloud/key.pem" }
        },
        {
          "type": "tuic",
          "tag": "tuic-in",
          "listen": "0.0.0.0",
          "listen_port": 8443,
          "congestion_control": "bbr",
          "users": [{ "uuid": "user-uuid-1", "name": "user1@domain.com", "password": "..." }],
          "tls": { "enabled": true, "server_name": "tuic.example.com", "alpn": ["h3"], "certificate_path": "…", "key_path": "…" }
        },
        {
          "type": "shadowsocks",
          "tag": "ss-in",
          "listen": "0.0.0.0",
          "listen_port": 8388,
          "method": "2022-blake3-aes-128-gcm",
          "password": "..."
        }
      ],
      "outbounds": [{ "type": "direct" }]
    }
  }
}
```

> 日志采集策略：`NORMAL` 为默认模式，Master 生成 `log.level=warn` 且 Agent 仅上报真实 Sing-box `WARN/ERROR`；`INFO`/`DEBUG` 是固定 30 分钟的管理员诊断模式，只临时覆盖最终配置的 `log.level`，保留 `configOverride` 的其他日志字段。`singboxLogCaptureLevel` 是可选的独立采集门槛（`WARN`/`INFO`/`DEBUG`），旧 Agent 忽略时仍按安全的 WARN/ERROR 策略工作。连接、访问、dial、connection closed 等输出标记为 `ACCESS`，NORMAL 模式不上传；stderr 不再自动升级为 WARN，无法解析级别的 stderr 按 INFO 处理。

> Agent 本地日志轮转：`agentLogRotation` 是可选配置字段，`maxSizeMb` 范围为 1~1024，`maxFiles` 范围为 1~20 且包含当前日志文件。新 Agent 收到后动态应用；旧 Agent 忽略该字段并继续业务运行，Master 根据 `agent_log_rotation` 能力标记其需要升级。配置字段缺失时 Agent 使用本地 YAML/环境变量，最终回退到 50 MiB 与 5 个文件。

> 物理端口限速 (`portSpeedLimits`)：可选映射 `{ [port]: limitMbps }`。Linux 边缘 Agent 收到后调用 `trafficshaper` 模块，通过 Linux `tc`（HTB 根队列与子类、u32 双向匹配）实施对应物理端口的出入双向流量整形；非 Linux 或无权限环境平滑跳过记 Warn；线路未配置限速时自动清理对应类规则。同时，入站生成支持 `tcp_fast_open`、`tcp_multi_path`、`udp_fragment`、`udp_timeout`、`proxy_protocol`，以及 `multiplex`、`masquerade`、`udp_over_tcp` 等 Sing-box 原生调优项。
> 
> 多路复用 (Multiplex) 与 TCP Brutal 协议契约：入站与出站 `multiplex` 配置支持 `protocol`（`smux`/`yamux`/`h2mux`）、`maxConnections` 与 `maxStreams` 互斥约束、`minStreams` 与 `padding`；`brutal` 拥塞控制在开启时强制要求正整数 `upMbps` 与 `downMbps` 速率期望。服务端构建器与客户端订阅构建器均内置防御守卫：若 `upMbps` 或 `downMbps` 缺失或非正数，坚决不向 Sing-box 配置中输出 `brutal` 块，杜绝内核报错 `brutal: invalid upload speed`。
> 
> 线路参数更新语义：线路更新接口（`PUT /api/lines/:id`）对 `params` 采取以提交参数为准的全量替换策略，彻底解决取消勾选（如停用多路复用、清空流控混淆等）时旧参数因递归深合并残留的问题；对于 Reality 私钥、ShadowTLS 内层密码等敏感机密，若更新入参未提供则按需安全继承历史数据。

> 用户注入规则与订阅输出及 `evaluateSubscriptionEntitlement` 一致：只交付当前有效、未耗尽且具有线路权限的真实用户身份；没有合法用户或绑定时不生成可认证业务入站。协议代理落地额外注入按源线路隔离的中继身份；不追加固定测速探针用户。

> 中继与测速计量规则：内部中继身份只有在节点、入站线路和登记的哈希匹配时才仅维护统计游标；合法订阅拨测直接使用管理员指定账号的真实身份，按正常线路倍率和套餐配额计费，未配置或权益不可用时拒绝执行。

中继配置示例：盲转发线路在入口节点生成如下端口转发入站；协议代理线路生成与 Line 协议对应的入口入站、出口 outbound 以及 route rule；`TARGET_LINE` 则将 outbound 的协议、参数、目标地址和端口取自所引用的直连线路；`UPSTREAM_NODE` 则将所引用外部上游节点的内部驼峰参数（`UpstreamNode.paramsJson`）严格归一化编译为 Sing-box 标准下划线出站结构（如 VMess `alter_id`、Hysteria2 `up_mbps`/`down_mbps`/`obfs`、TUIC `congestion_control`/`zero_rtt_handshake`、TLS `server_name`/`utls`/`reality`、gRPC `service_name` 等），禁止将内部驼峰字段直接透传至 Sing-box `outbounds`。
```json
{
  "type": "direct",
  "tag": "relay-line-uuid",
  "listen": "0.0.0.0",
  "listen_port": 8443,
  "override_address": "203.0.113.10",
  "override_port": 443
}
```
线路 CRUD、套餐/用户订阅变动均通过现有 250ms 防抖机制触发相关在线节点的 `config_sync`；目标线路或目标节点地址变更也会刷新桥接入口节点。节点上的配置来源始终是 Line 与节点级 `configOverride`。

##### 反向多路复用隧道编排与协同 (Yamux Reverse Tunnel)

当存在以 NAT 节点（`reachability=NAT`）作为落地出口的中继线路时，Master 会在 `config_sync` 数据包中为入口 VPS 节点和落地 NAT 节点注入 `tunnelConfigs` 数组：

```json
{
  "type": "config_sync",
  "data": {
    "version": 1,
    "singboxConfig": { ... },
    "tunnelConfigs": [
      {
        "id": "tunnel-39001",
        "role": "SERVER",
        "listenPort": 39001,
        "serverAddr": "entry.vps.example.com:39001",
        "secret": "high-entropy-tunnel-secret",
        "mappings": [
          { "lineId": "line-uuid", "localPort": 30001, "targetPort": 30001 }
        ]
      }
    ]
  }
}
```

- **拓扑聚合机制 (Node-to-Node Aggregated Mux)**：同一对 `(entryNode, landingNode)` 之间无论承载多少条中继线路，均复用单一底层 TLS 长连接与单一 `tunnelPort`。多条线路的端口映射在 `mappings` 中统一聚合分发，由底层 Yamux 虚拟 Stream 进行数据解复用，极大节省系统 Socket 与 NAT 连接池资源。
- **统一隧道鉴权标识与地址解析**：隧道标识在入口端与落地端统一采用 `tunnel-<port>`，握手时支持版本归一化校验；落地客户端拨号地址（`serverAddr`）优先读取线路开启的端点覆盖域名（`line.endpointOverrideEnabled && line.serverHost`），若未开启则回退使用入口节点的 `serverHost`，支持配置合法域名并携带 SNI 建立安全 TLS 1.3 连接。
- **角色协作机制**：
  - **入口节点 (`role: "SERVER"`)**：在 `targetPort` 上开启 TLS 监听服务；当收到落地 NAT 客户端的主动反向拨号并验证预共享密钥（`secret`）后，升级为 Yamux Session；同时在本地 `127.0.0.1:<remotePort>` 启动监听转发器，将进入该端口的流量通过 Yamux Stream 穿透转发给对端。
  - **落地 NAT 节点 (`role: "CLIENT"`)**：作为客户端主动向公网入口节点的 `targetHost:targetPort` 发起 TLS 拨号；握手并认证后保持 Yamux Session（集成 25s 心跳保活与指数退避断线重连，自愈家宽 PPPoE 重拨）；当对端发起新 Stream 时，主动连接落地主机本地的 `127.0.0.1:<localPort>`（落地 Sing-box 入站）。
- **监听收敛与流量重定向**：
  - 入口公网 VPS 节点的 Sing-box 中继出站目标（`override_address`）自动重定向为 `127.0.0.1`，直接将中继流量喂入本地的隧道转发端口；
  - 落地 NAT 节点上的 Sing-box 业务入站监听地址强制绑定至 `127.0.0.1`，避免在家庭/内网局域网中暴露端口。
- **落地局域网安全访问防护**：
  - 若中继线路的 `allowLanAccess` 为 `false`（默认策略），Master 在为落地 NAT 节点生成 Sing-box 配置时，会在 `route.rules` 首位自动注入局域网阻断规则，将私有网段（`geoip:private`，涵盖 `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `::1/128`, `fc00::/7`, `fe80::/10` 等）路由至 `reject` 出站，杜绝外部翻墙流量穿透访问家庭 NAS、路由器管理面板等局域网资产；
  - 仅当管理员显式开启 `allowLanAccess: true` 时，私网拦截规则放行，允许通过代理访问落地内网设备。

#### 3. 遥测心跳与流量上报 (`heartbeat`) —— Agent -> Master (每 5~10 秒)

协议仍为 v2。WS `heartbeat.data.trafficSample` 可选，含 `generation`、`sequence` 和 `kernelInstanceId`。HTTP `POST /agent/poll` 使用可选 `X-Riri-Traffic-Sample` 请求头，格式为 `generation.sequence.kernelInstanceId`。代次和序号为正的有符号 64 位十进制字符串，实例 ID 为最多 64 个大写 Base32 字符。旧 Master 可忽略这些字段。新 Master 对旧 Agent 只计超过历史高水位的方向差值。节点首份带代次样本遇到旧游标时仅建立新基线，之后只接收有效且前进的样本。旧代次、已接收序号、同代次实例冲突及缺失或无效的标记不影响健康和配置。空流量报告不推进账务水位。
```json
{
  "type": "heartbeat",
  "data": {
    "protocolVersion": 2,
    "cpuUsage": 12.5,
    "memoryUsage": 38.2,
    "bandwidthRate": 1048576,
    "uploadRate": 262144,
    "downloadRate": 786432,
    "kernelRunning": true,
    "appliedConfigVersion": 3,
    "lastError": "",
    "capabilities": ["mirror_proxy", "singbox_log_capture", "agent_log_rotation", "device_tracking"],
    "onlineDevices": [
      { "userUuid": "user-uuid-1", "ip": "203.0.113.10", "lineId": "line-uuid", "connections": 2, "lastSeenAt": 1780000000 }
    ],
    "trafficSnapshots": [
      { "userUuid": "user-uuid-1", "uploadTotal": "52428800", "downloadTotal": "104857600" },
      { "userUuid": "user-uuid-2", "uploadTotal": "1024000", "downloadTotal": "2048000" }
    ]
  }
}
```

> **实现状态**：`cpuUsage` / `memoryUsage` / `bandwidthRate` / `uploadRate` / `downloadRate` / `trafficSnapshots` 均已实现 ⭐。Agent 通过 gopsutil 以 1 秒差分拆分网卡上行与下行速率，并保留 `bandwidthRate = uploadRate + downloadRate`；计数器回绕或采样异常时对应速率为 0。Agent 通过 Sing-box `experimental.v2ray_api` 的本地 gRPC `StatsService.QueryStats(reset=false)` 读取累计用户计数，Master 按节点与原始凭证维护 `TrafficCursor` 并计算增量，因此 Agent 不会因断线、重试或 Master 暂时不可用而清零统计数据。`uploadTotal` / `downloadTotal` 使用十进制字符串；统计用户名称当前使用入站配置中的邮箱，Master 同时兼容按 UUID 或邮箱回查用户。共享密码模式的 Shadowsocks 入站没有可区分的用户身份，不产生按用户记录。
>
> **落库约束**：Master 在异步读取前入队，同节点只有一个心跳处理器。同代次积压合并较高序号的非空样本，跨代次保留待提交样本。累计值相等不生成流水，同代次下降保留该方向高水位并告警。未知凭证只建立游标基线，不计费。`TrafficLog.upload/download` 始终记录物理增量，用户与订阅配额按归属线路的 `trafficRate` 折算值批量扣减；没有归属线路时倍率按 `1.0` 处理。协议代理/异构桥接的内部凭证只更新 `TrafficCursor`，不生成流水或扣费。Master 写入流水时优先关联 ACTIVE 入口线路；没有入口线路时回退到 ACTIVE `RELAY + BLIND_FORWARD` 出口承载线路。`TrafficSampleWatermark`、`Subscription.trafficUsedBytes`、`User.trafficUsedBytes` 与 `TrafficCursor` 在同一短事务内提交，成功后生成物理及计费小时增量。节点遥测、速率聚合与流量账务分开落库，速率历史保留 30 天并由低频巡检清理。
>
> **内核与版本字段（v0.3.0，可选，向后兼容）**：`kernelRunning`（内核进程存活）、`appliedConfigVersion`（当前生效配置版本，对应 `config_sync.version`）、`lastError`（最近一次失败原因：check 失败/启动失败/异常退出采样 stderr 尾部 8KB；空串或省略表示无错误）、`agentVersion`、`osArch`、`kernelVersion`（内核未拉起或探测中可省略或上报空串，Master 网关自适应放行并保留最新有效值）。Master 落 `Node.kernelRunning` / `Node.configError` / `Node.agentVersion` / `Node.osArch` / `Node.kernelVersion`；旧版 Agent 不携带这些字段，对应列保持原值。
>
> **离线状态收敛机制**：当节点连接断开或因心跳超时被后台巡检标记为 `OFFLINE` 时，Master 自动将瞬态遥测字段清空（`kernelRunning = null`, `cpuUsage = null`, `memoryUsage = null`, `bandwidthRate = 0`, `uploadRate = 0`, `downloadRate = 0`），前端与管理 API 统一对离线节点的内核状态呈现为未确定状态破折号（`—`），杜绝失联节点历史内核存活状态遗留误导。

#### 在线设备上报与踢下线（可选，向后兼容）
Agent 可在 `heartbeat` 中附带 `onlineDevices[]`（无活跃连接时序列化为空数组 `[]`，不发送 `null`），单条包含 `{ userUuid, ip, lineId?, connections, lastSeenAt }`；仅声明 `device_tracking` 能力的节点参与设备追踪（内核二进制变更或自愈释放后动态重探测该能力）。Agent 每 2 秒查询本机 Sing-box loopback Clash API `/connections`（支持可选 `secret` Bearer 鉴权与 `configOverride` / `CLASH_API_LISTEN` 自定义回环端口），根据连接元数据汇总用户/IP/线路并执行节点本地限制；Agent 与 Master 均自动忽略 `127.0.0.1`、`::1`、`0.0.0.0`、`::` 等回环与未指定地址，避免反向隧道落地节点的本机转发流量被误判为客户端设备。Master 按用户与客户端 IP 跨节点去重，在进程内存保留最近报告，超过 `deviceOnlineWindowSecs`（15~600 秒，默认 60 秒）即视为过期，不持久化在线报告。上限超出时保留较早在线设备（阻断期内的设备不占用名额，活跃设备持续续期首次发现时间）并断开新设备连接，短连接可能在采样间隔内结束而未被观察到。

Master 在 `config_sync.data.userDeviceLimits` 下发有效的正数限制，使用邮箱和 UUID 两种凭证键；缺失键表示不限。配置优先级为用户覆盖（`null` 跟随套餐，`0` 显式不限）与订阅套餐（已保存套餐快照优先于当前套餐），全局开关关闭时不自动执行，但手动踢设备仍可用。

管理员或用户发起踢设备时，WS 下发 `kick_devices`（`{ taskId, items: [{ userUuid, ip?, blockDurationSecs? }] }`），Agent 回传 `kick_devices_result`（`{ taskId, success, message, kickedConnections }`）。HTTP 轮询兼容使用响应任务 `kick_devices_task` 与请求回执数组 `kickDevicesResults`；每个数组项沿用上述设备/回执字段。踢设备只投递到当前报告含目标用户设备的在线节点，空 `ip` 表示该用户全部设备；默认阻断 60 秒，且 Master 与 Agent 在下发/执行踢出时立即从内存设备报告中剔除对应条目。

#### 4. 配置应用回执 (`config_apply_result`) —— Agent -> Master (v0.3.0)
Agent 处理每条 `config_sync` 后回执结果，Master 落 `Node.configError`（成功清空、失败记原因，截断 8KB）：
```json
{ "type": "config_apply_result", "data": { "version": 3, "success": true, "message": "ok" } }
```
失败示例（预检拒绝，Agent 侧已回滚 lastGood 配置、内核继续使用旧配置）：
```json
{ "type": "config_apply_result", "data": { "version": 4, "success": false, "message": "sing-box check: ERROR: decode inbound ..." } }
```

#### 5. 远程升级回执 (`upgrade_result`) —— Agent -> Master (v0.3.0)
```json
{
  "type": "upgrade_result",
  "data": {
    "taskId": "task-uuid",
    "target": "singbox",
    "version": "1.11.0",
    "success": true,
    "message": "ok"
  }
}
```

Agent 对下载文件流式计算 SHA-256；Sing-box 升级还会使用当前配置预检、停止旧进程、原子替换并确认新进程启动。新进程启动失败时恢复 `.riri-old` 备份并重试旧版本。Agent 自身升级成功后保留原命令行参数平滑重启。

#### 6. 网络探针回执 (`probe_result`) —— Agent -> Master (v0.3.0)
```json
{
  "type": "probe_result",
  "data": {
    "taskId": "task-uuid",
    "success": true,
    "results": [
      { "type": "tcp", "target": "example.com", "success": true, "latencyMs": 32, "packetLossPercent": 0 },
      { "type": "dns", "target": "example.com", "success": true, "latencyMs": 8, "addresses": ["93.184.216.34"], "packetLossPercent": 0 }
    ]
  }
}
```

#### 7. 运行日志上报 (`log_report`) —— Agent -> Master (v0.6.12，v0.8.13 扩展)
Agent 在运行期通过有界环形缓冲区采集自身运行日志与托管的 Sing-box 日志并批量上报，交由 Master `SystemLogsService` 统一入库与实时推流：
- **真实级别解析**：Agent 去除 ANSI 控制字符，解析 Sing-box `DEBUG/TRACE -> DEBUG`、`INFO -> INFO`、`WARN -> WARN`、`ERROR/FATAL/PANIC -> ERROR`；stderr 仅作为 `metadata.stream` 元数据，不再自动升级为 WARN，未知级别默认按 INFO；QUIC/Hysteria2 正常流关闭（`canceled by remote/local with error code 0`）识别为 `ACCESS` 并降级为 `INFO`。进程异常退出、启动失败和配置预检失败由 Agent supervisor 生成结构化生命周期 WARN/ERROR；Agent 结构化日志中的 `error` 接口字段统一序列化为可读错误字符串。
- **分级过滤策略**：Agent 自身日志继续上报 `INFO` / `WARN` / `ERROR`；Sing-box 在 `NORMAL` 模式只上报真实 `WARN/ERROR`，仅抑制 INFO/DEBUG 级别的 `ACCESS` 高频连接日志。管理员开启 `INFO`/`DEBUG` 诊断后按下发门槛放行，固定 30 分钟后自动恢复。Master 会再次按节点有效诊断状态拦截旧 Agent 或异常客户端发送的 Sing-box INFO/DEBUG。
- **重复合并与安全**：相同节点、模块、标准化消息的 Sing-box WARN 在 60 秒内合并为一条并在 `metadata.repeatCount` 记录次数；ERROR 不合并。入库和实时推流沿用日志脱敏，并清洗域名、IP、Token、密码与密钥模式。系统日志不承担流量计费，流量仍来自 StatsService/heartbeat/小时桶。
- **上报触发与失败重入队机制**：WS 长连接下通过绑定单次会话生命周期的独立 goroutine 每 2 秒批量上报（单次至多 50 条），当捕获到 `ERROR` 级别日志时立即触发快速刷新上报；HTTP 轮询模式下随 `POST /api/v1/agent/poll` 请求体中的可选 `logs` 数组字段批量携带上报。当 WS 帧发送或 HTTP 轮询请求失败时，已取出的日志批次会重入队至有界环形缓冲区且不打印递归 WARN 日志，待重连后继续上报。

##### 日志可信度与只读快照扩展（加性兼容）
- `log_report.logs[]` 及 HTTP poll 的 `logs[]` 可选携带 `occurredAt`（RFC3339 UTC）、`sequence`（安全非负整数）、`agentInstanceId`（≤128 字符）。缺失字段兼容旧 Agent；Master 使用合法且不超过接收时间 5 分钟的发生时间排序，异常时回退接收时间，在 metadata 保留 `receivedAt`、`timeQuality` 和上述关联字段。相同时间按 id 稳定排序；时间质量不等于时钟同步保证。
- ACCESS 仅抑制 INFO/DEBUG，任何真实 WARN/ERROR 都不得因连接关键词被过滤；只有明确的 QUIC 正常关闭可降为 INFO。采集门槛独立于 Agent 控制台门槛。metadata 可含 `event`、`errorCategory`、`operationId`、`kernelInstanceId` 和累计 `collectorStats`（filtered/coalesced/dropped/truncated/requeued），计数按实例重置，WS 成功不等于持久化确认。Agent 队列最多 500 条，上报最多 50 条且完整 JSON 留在 64 KiB 预算内；HTTP 服务端继续兼容旧 Agent 的 100 条短日志批次，WS 上限仍为 50 条，二者共用内容/时间/metadata 校验。WS 写入使用 5 秒 deadline，HTTP 请求失败、非成功状态、响应解码或协议错误重入队，均为内存尽力投递而非持久化确认。
- 能力 `singbox_diagnostics_snapshot` 支持 `diagnostics_snapshot_task` 下行 `{ taskId, timeoutMs: 3000 }`，WS 与 HTTP tasks 共用。Agent 异步收集不修改配置、不重启内核的只读快照，通过 AGENT/NodeDiagnostics 日志返回 `metadata.event=diagnostics_snapshot`、`metadata.taskId`、运行实例/PID/uptime/进程资源和本地 API 有界检查结果（不可用明确标记，不输出连接地址或凭据）。实际 applied 配置中仅允许字面 loopback Clash API `/version`，不查询连接，不访问公共目标；每 60 秒周期采样与手动任务共用单并发、10 秒限频和 3 秒 context 预算，任务 ID 去重缓存最多 256 条、15 分钟。资源 API 取消能力依赖平台，不承诺硬实时；取消/进程换代不能产生伪恢复。快照不持有配置应用锁、不阻断 reload；HTTP 快照任务仅下发一次、未下发请求 30 秒过期，该任务不沿用升级持久化语义。
- 管理员 `POST /admin/nodes/:id/diagnostics-snapshot` 返回 `{ nodeId, taskId, requested }`；仅在线且宣告能力的节点支持，旧 Agent 返回 409 升级提示。结果通过日志按 taskId 检索，未收到结果不代表健康。配置回执 success 只表示配置已接受/预检通过，不表示重启完成或业务网络恢复，生命周期日志分别记录 unchanged/restart/start/exit。
- `GET /logs/metrics` 接受日志查询同款过滤及 `hours`（1–168，默认24）；旧字段 `avgLatencyMs` 仅统计 SERVER/HTTP 的 HTTP 请求 `durationMs`，不是代理延迟。趋势最多取 20,000 条并通过 `sampled`/`sampleLimit` 显式提示，分类计数仍查询全量。加性 `ingestion` 提供主控实例累计 filtered/dropped/persistenceFailures/retries/persisted、队列条数与字节；其中 retries 为重入队条数，不是批次数。内存累计指标重启归零，实时流未承诺已落库。
- Master 持久化队列最多 5000 条/8 MiB（含 in-flight），每批最多 500 条、失败最多尝试 3 次，下一次刷新再重试；容量紧张优先保留 WARN/ERROR 和结构化诊断证据，超过预算仍可能丢失并计数。SSE 可见不表示已写库，进程退出也不保证内存日志全部送达。
- `GET /logs/export?format=bundle` 增加诊断 JSON `{ schemaVersion:1, manifest, nodes, logs }`：manifest 含生成时间、过滤、匹配条数/导出条数、5000 上限、truncated、pending、ingestion 与时间范围，nodes 仅白名单版本/架构/配置状态，不输出 host/token/config。原 json 数组与 csv 保持兼容，响应头 `X-Logs-Truncated` 提示5000上限；bundle完整性只指本次查询，不承诺未采集/已清理/未确认日志零丢失。
- 普通日志目标以进程内随机 HMAC 密钥生成匿名引用，保留同一 Master 进程内相关性，重启改变引用；凭据全部遮蔽，不保留前后缀。脱敏识别合法 IP/目标上下文，不把时间、代码标识符和版本误当目标。仅上文「邮件发送日志契约」的服务端专用白名单业务字段可保留明文；凭据禁入规则不变。
- SSE 过滤新增 module/traceId/userId/startTime/endTime，与查询一致；不提供重放保证。
```json
{
  "type": "log_report",
  "data": {
    "logs": [
      {
        "level": "ERROR",
        "module": "Singbox",
        "source": "SINGBOX",
        "message": "inbound/vless[vless-in]: failed to listen: address already in use",
        "metadata": { "line": 42 }
      }
    ]
  }
}
```

Master 对 Agent 上行 JSON 做运行时结构校验：只接受 `heartbeat`、`config_apply_result`、`upgrade_result`、`probe_result`、`restart_agent_result`、`kick_devices_result` 与 `log_report` 上行消息，数值必须为有限/安全非负数，数组和文本字段有数量与长度上限；无效消息只记录脱敏告警，不进入业务服务。

## 2.4 二进制资源中心 API（v0.5.0，v0.9.x 扩展重构）

以下管理接口均需要管理员 JWT 与 `ADMIN` 角色（仅管理跨平台 `AGENT` 二进制资源，Sing-box 内核已内嵌于 Agent 中）：

| 方法 | 路径 | 用途 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/admin/binary-resources` | 服务端分页查询 Agent 资源列表；支持 `page`、`pageSize`（≤100）、`search`（匹配版本号或备注）、`status`、`platform`（如 `linux-amd64`）参数；响应为 `{ data, total, page, pageSize, supportedTargets, summary }`，`supportedTargets` 固定为 5 个 Agent 架构目标（`agent-linux-amd64`、`agent-linux-arm64`、`agent-macos-amd64`、`agent-macos-arm64`、`agent-windows-amd64`）。`summary` 聚合全部匹配行的 `totalBytes` 与 `reclaimableBytes`。 |
| `GET` | `/api/v1/admin/binary-resources/github-releases` | 读取系统设置 `githubRepoUrl`（支持 `?repoUrl=` 临时覆盖）对应的 GitHub Releases 列表（支持 `githubMirrorUrls` 镜像与官方源自动回退），优先从匹配的 Agent 资产文件名中提取真实 Agent 版本号并按版本去重（优先保留 `agent-v*` 独立发布条目），同时校验本地磁盘物理文件完整性后标记是否已入库（`imported`），并返回当前默认下载源 `defaultSource`。 |
| `POST` | `/api/v1/admin/binary-resources/github-import` | 从项目 GitHub Release 一键拉取指定 `tagName` 的全部或指定 `targets` 架构资产；具备全有或全无（All-or-Nothing）强原子性（先全量流式下载并解压校验全部目标平台资产，任一平台超时/断流/失败或客户端断开请求时整体中止且不写入半成品记录），支持镜像流空闲超时（6s）熔断与自动回退至下一镜像及 GitHub 官方源。 |
| `POST` | `/api/v1/admin/binary-resources/github-mirrors/test` | 对配置的 `githubMirrorUrls`（或请求体传入的 `mirrorUrls`）与 GitHub 官方源（`https://github.com`）并发执行真实 Release 资产或仓库字节流采样测速（检测仅返回响应头但卡死 0 B/s 的假活镜像），返回各候选源的可用性、首字节延迟、流式耗时、估算速率与推荐最快源 `recommendedMirrorUrl`。 |
| `GET` | `/api/v1/admin/binary-resources/:id` | 查看资源详情、平台文件与最近分发任务。 |
| `PATCH` | `/api/v1/admin/binary-resources/:id` | 编辑资源 `notes` 与 `compatibility`（兼容性约束对象，字段白名单：`minAgentProtocolVersion`/`maxAgentProtocolVersion` 数字，`minAgentVersion`/`maxAgentVersion`/`cronetVersion` 字符串）。 |
| `DELETE` | `/api/v1/admin/binary-resources/:id` | 物理删除任意资源（不区分来源或状态，包含默认资源或有历史分发任务的资源均可直接删除）。删除时自动解除节点与部署任务外键引用、清理磁盘资产文件、在 `.seeded-releases.json` 标记防止重启复活，并在删除默认版本时自动将默认标记转移至最新 `ACTIVE` 资源。 |
| `POST` | `/api/v1/admin/binary-resources/batch` | 批量操作：`{ action: 'activate' \| 'disable' \| 'retire' \| 'delete', ids: string[] }`（≤100 项）；逐项执行并返回 `{ succeeded, failed, results: [{ id, ok, error? }] }`。 |
| `POST` | `/api/v1/admin/binary-resources/upload` | `multipart/form-data` 上传本地二进制或 `.tar.gz`/`.tgz`/`.zip` 归档包（上限 100 MiB）；自动解压、解析 ELF/Mach-O/PE 魔数头识别 `target`、提取内嵌 `RIRICLOUD_AGENT_VERSION:<ver>` 标记或文件名版本号、计算 SHA-256 并直接启用入库（`upstreamVersion`/`target`/`sha256` 均为可选覆盖项）。 |
| `POST` | `/api/v1/admin/binary-resources/import` | 仅需提供 `url`（HTTP/HTTPS 下载地址），服务端自动下载、解压、识别平台架构与版本号、计算 SHA-256 并启用入库。 |
| `POST` | `/api/v1/admin/binary-resources/:id/activate` | 启用资源。 |
| `POST` | `/api/v1/admin/binary-resources/:id/disable` | 停用资源并自动转移默认标记。 |
| `POST` | `/api/v1/admin/binary-resources/:id/retire` | 归档资源并自动转移默认标记。 |
| `POST` | `/api/v1/admin/binary-resources/:id/restore` | 将 `RETIRED` 归档资源恢复为 `DISABLED`。 |
| `POST` | `/api/v1/admin/binary-resources/:id/default` | 将 ACTIVE 资源设为默认版本。 |
| `GET` | `/api/v1/admin/binary-resources/:id/deployments` | 分页查询该资源的分发任务；支持 `page`、`pageSize`、`status` 参数，行内含节点摘要。 |
| `GET` | `/api/v1/admin/nodes/:id/tasks` | 分页查询该节点的升级分发任务；支持 `page`、`pageSize`、`status` 参数，行内含资源版本摘要与 `previousAssetId`（回滚依据）。 |

所有资源管理操作（上传、URL 导入、GitHub Release 拉取、编辑、启停、归档、恢复、切换默认、删除）均统一通过 `SystemLogsService.enqueue` 写入系统日志（`source='SERVER'`、`module='BinaryResource'`），不再提供独立的 `audit-logs` 端点。

节点升级 `POST /api/v1/admin/nodes/:id/upgrade` 支持可选 `resourceId`。服务端根据节点 OS/架构选择资源的 `assetId`，下发响应包含 `resourceId`、`assetId`、主文件 URL/SHA-256 与 `files[]`。兼容下载端点仍保留：`GET /api/v1/downloads/binaries/:target`、`GET /api/v1/downloads/binary-assets/:id` 与 `GET /api/v1/downloads/binary-files/:id`，均使用 AgentToken。

---

## 2.3 Master-Agent HTTP/HTTPS 轮询协议

HTTP 模式使用单一合一端点：
```
POST http(s)://<master-host>/api/v1/agent/poll
X-Agent-Token: <AGENT_TOKEN>
Content-Type: application/json
```

该端点通过 `@Public()` 绕过 JWT，但必须在 `X-Agent-Token` 中提供有效节点凭证；凭证无效、节点禁用或缺失时返回 `401`。HTTP 轮询与 WS 共用 `AgentService`，上行遥测、流量事务、配置回执和任务回执使用同一套业务规则。

### 2.3.1 Agent -> Master 请求体

```json
{
  "protocolVersion": 2,
  "cpuUsage": 12.5,
  "memoryUsage": 38.2,
  "bandwidthRate": 1048576,
  "uploadRate": 262144,
  "downloadRate": 786432,
  "kernelRunning": true,
  "appliedConfigVersion": 3,
  "lastError": "",
  "agentVersion": "0.3.0",
  "osArch": "linux/amd64",
  "kernelVersion": "1.11.0",
  "capabilities": ["mirror_proxy", "singbox_log_capture", "agent_log_rotation", "device_tracking"],
  "onlineDevices": [
    { "userUuid": "user-uuid-1", "ip": "203.0.113.10", "lineId": "line-uuid", "connections": 2, "lastSeenAt": 1780000000 }
  ],
  "trafficSnapshots": [],
  "kickDevicesResults": [],
  "configApplyResults": [
    { "version": 3, "success": true, "message": "ok" }
  ],
  "upgradeResults": [],
  "probeResults": [],
  "restartAgentResults": []
}
```

`onlineDevices` 与 `kickDevicesResults` 均为可选数组，分别最多 1024 项和 8 项；`configApplyResults`、`upgradeResults`、`probeResults`、`restartAgentResults` 每类最多 8 项。请求仍会先按心跳规则更新节点遥测与流量，再处理回执。节点遥测与流量账务分开落库，但流量日志和两处配额更新保持在同一短事务内。

### 2.3.2 Master -> Agent 响应体

```json
{
  "protocolVersion": 2,
  "needUpdate": true,
  "version": 4,
  "singboxLogCaptureLevel": "WARN",
  "singboxConfig": { "log": { "level": "warn" }, "inbounds": [], "outbounds": [{ "type": "direct", "tag": "direct" }] },
  "userDeviceLimits": { "user@example.com": 2, "user-uuid-1": 2 },
  "tasks": [
    { "type": "probe_task", "data": { "taskId": "task-uuid", "probes": [{ "type": "dns", "target": "example.com" }] } }
  ],
  "nextPollSecs": 15
}
```

当 `needUpdate=false` 时 `singboxConfig` 为 `null`；`tasks` 中的升级/探针/Agent 重启任务在 Agent 侧异步执行，并在下一次轮询的回执数组中提交。Master 会在回执到达前保留已投递任务，网络丢包后按 60 秒重试，回执成功后任务状态变为 `COMPLETED`。`nextPollSecs` 由节点配置给出，服务端限制在 5~300 秒。Master 返回的 `protocolVersion` 必须为 `2`，Agent 收到其他版本时拒绝继续通信并等待升级。

### 2.3.3 健康判定

- WS/WSS：最后上报超过 15 秒且没有新连接时标记 `OFFLINE`。
- HTTP/HTTPS：最后上报超过 `3 × pollIntervalSecs`（默认 45 秒）时标记 `OFFLINE`。
- 任一模式重新上报都会恢复 `ONLINE`，并把 `communicationMode` 更新为实际传输模式。
- Master 重启后的 60 秒内，订阅线路计算会对最近一次心跳仍处于上述健康窗口内的 `OFFLINE` 节点启用临时恢复宽限；超过宽限期或心跳已明显过期的节点仍会从订阅中移除，手动 `DISABLED` 节点不会被宽限放行。
- 离线扫描按扫描时读取的 `lastSeenAt` 做乐观并发校验；节点在扫描期间重新上报心跳时，旧扫描结果不会覆盖其在线状态。

---

## 3. 通用多格式订阅协议 (`/sub/:token`)

用户在各种客户端添加订阅链接：
```
http(s)://<master-host>/api/v1/sub/:token
```

### 3.0 Nginx 伪静态订阅地址

部署了 Nginx 示例配置后，可额外使用以下对外地址：

```text
GET https://<domain>/<UUID>
GET https://<domain>/<prefix>/<UUID>
```

这两个地址不是新的后端 API。Nginx 仅对严格匹配 UUID 的单段路径执行内部 rewrite：

```text
/<UUID>          -> /api/v1/sub/<UUID>
/<prefix>/<UUID> -> /api/v1/sub/<UUID>
```

rewrite 不覆盖原始查询字符串，因此 `?type=clash`、`?type=sing-box` 等参数会继续传给订阅接口；`User-Agent` 和订阅响应头也由 Nginx 原样转发。`/login`、`/admin`、`/api/**`、`/ws/agent` 等非 UUID 路径继续交给 Master，WebSocket 路径单独配置 Upgrade/Connection 头。无效 Token、过期订阅、禁用账号以及在开启强制邮箱验证（`enforceEmailVerification=true`）时未核验邮箱的普通用户（管理员豁免）继续沿用后端统一的 404/403 语义（返回明确错误提示）。

前端系统设置 `subscriptionShortLinksEnabled` 默认关闭，只控制用户界面展示的链接形式，不检测 Nginx 是否已配置。`subscriptionBaseUrl` 可包含 pathname，例如 `https://domain.com/panel` 会生成 `https://domain.com/panel/<UUID>`；Nginx 的 location/rewrite 前缀必须与其保持一致。完整配置见 `scripts/nginx/riricloud.conf.example`。

> **实现状态（v0.4.0）**：三种格式、自动协商与全协议线路输出均已实现 ⭐。订阅引擎统一通过 `LinesService` 获取线路视图，不再回退到旧 Node 入站查询；订阅按**线路**逐条生成：仅含公开、启用且入口/出口节点均在线的线路，Master 重启后的短暂恢复宽限期内例外保留最近心跳仍有效的离线节点线路；线路输出使用其最终对外地址/端口，启用 `endpointOverrideEnabled` 时三种格式的 `server`/`server_port`（或 URI 主机/端口）均使用 `serverHost/serverPort` 覆盖值，并应用线路 SNI/Host 覆盖，否则回退到 Line 自身的 TLS/Transport 参数。单条线路对应一个 `protocolType` + `params`，重名全局去重；`nodes` 字段仅作为旧客户端兼容镜像。

### 3.1 客户端请求头自动识别与参数适配
- 格式协商优先级：显式 `?type=` 参数 > User-Agent 嗅探 > 默认 Base64。
- `?type=clash` 或 User-Agent 包含 `Clash` / `meta` / `Mihomo`：输出 **Clash Meta YAML**（`Content-Type: text/yaml`）。⭐ 完整最小可用配置：`mixed-port`/`mode`/`log-level` 基础段 + `proxies[]` + `节点选择` select 策略组 + `MATCH` 兜底规则。支持 VLESS、VMess、Trojan、Hysteria 2、TUIC、Shadowsocks 等主流协议代理（含 `ws-opts`、`grpc-opts`、`httpupgrade-opts`、`reality-opts`）。
- `?type=sing-box` 或 User-Agent 包含 `sing-box`：输出 **Sing-box Client JSON**（`Content-Type: application/json`）。⭐ `outbounds[]`（全协议出站，解耦 `transport` 与 `tls` 配置）+ `direct` 兜底出站，tag 同样去重。
- 默认输出经过 Base64 编码的标准 URI 列表（适配 Shadowrocket、v2rayN、v2rayNG、NekoBox 等）：⭐
  ```
  vless://<UUID>@<IP>:<PORT>?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.apple.com&fp=chrome&pbk=<PUBLIC_KEY>&sid=<SHORT_ID>&type=tcp#东京线路%20[1.5x]
  vmess://<BASE64_JSON>#东京线路
  trojan://<PASSWORD>@<IP>:<PORT>?sni=trojan.example.com&type=ws&path=/ws#东京线路
  hy2://<PASSWORD>@<IP>:<PORT>?sni=hy.example.com&alpn=h3&insecure=1&upmbps=100&downmbps=500#东京线路
  tuic://<UUID>:<PASSWORD>@<IP>:<PORT>?congestion_control=bbr&alpn=h3&sni=…&udp_relay_mode=native#东京线路
  ss://<BASE64URL(method:password)>@<IP>:<PORT>#东京线路   (SIP002)
  naive+https://<USERNAME>:<PASSWORD>@<IP>:<PORT>#东京线路
  ```
  凭证：hy2/trojan/tuic/naive 密码取 `User.password ?? User.uuid`；SS 共享模式使用入站密钥，多用户 SS2022 使用 `server_password:user_password`；vless/vmess/tuic 用户名为 `User.uuid`。

> **协议兼容约束**：VMess 入站用户字段使用 `alterId`，Sing-box VMess 出站（含 `PROTOCOL_PROXY`、`TARGET_LINE`、`UPSTREAM_NODE` 中继出站及客户端 Sing-box 订阅出站）统一使用 `alter_id`；ShadowTLS 仅支持 v3，必须配置 SS2022 内层，服务端生成 `shadowtls` 外层入站与 `127.0.0.1:0` 的回环 SS 入站并通过 `detour` 串联，不再接受 v2 或独立 ShadowTLS 密码；SS2022 在共享模式、多用户模式和 ShadowTLS 内层均输出算法要求长度的 Base64 密钥。WebSocket 的 `host` 会转换为 `headers.Host`，不会写入 sing-box transport 顶层；标准 TLS 的 ALPN 由线路 `params.tls.alpn` 数组透传，Reality 不携带 ALPN；TUIC `zero_rtt_handshake` 默认关闭。协议代理中继仅允许目标为 VLESS、VMess、Trojan、Hysteria2、TUIC、Shadowsocks 或 NaiveProxy，避免生成无法工作的本地代理出站。

### 3.2 流量与有效期标准响应头 (UserInfo Header)
订阅接口返回标准响应头，主流客户端会自动在首页显示流量条与过期日；`Profile-Update-Interval` 的值由 `subscriptionUpdateIntervalHours` 动态读取，`includeUsageHeaders=false` 时不返回用量头：
```http
Subscription-Userinfo: upload=524288000; download=2147483648; total=107374182400; expire=1789123456
Profile-Update-Interval: 24
```

### 3.3 订阅分流规则与策略组编译规范

Master 订阅编译引擎（`builders.ts`）支持通过 `SubscriptionTemplate` 定义策略组、分流规则集与 DNS 配置：
- **策略组编译 (`proxyGroupsJson`)**：支持 `select`、`url-test`、`fallback`、`load-balance` 等类型。在 Clash 编译为对应 `proxy-groups`，在 Sing-box 编译为 `selector` 或带探针属性的 `urltest` 出站；策略组中的 `all`/`$all`/`$nodes` 宏自动替换为可用线路列表，并保留 `DIRECT`（Sing-box 映射为 `direct`）、`REJECT`（Sing-box 映射为 `block`）与策略组之间的层级嵌套引用。
- **规则类型与双端映射 (`ruleSetsJson`)**：
  - `remote-rule-set`（兼容 `rule-set` 别名）：Clash 编译为 `rule-providers` (HTTP yaml/mrs，默认行为 `behavior: classical` 并自动分配本地缓存 `path: ./ruleset/<name>.yaml`，完美兼容含 DOMAIN/DOMAIN-SUFFIX/IP-CIDR 等各大主流规则集格式) 与 `RULE-SET` 引用；同时若配置了 `rules` 列表，双端自动优先输出内联 `DOMAIN-SUFFIX`（Sing-box `domain_suffix`），提供零延迟极速冷启动与下载失败回退保护；Sing-box 编译为 `route.rule_set` (remote srs 二进制或 json source) 与 `route.rules` 中的 `rule_set` 匹配。
  - `geoip`：Clash 编译为 `GEOIP,<CODE>,<TARGET>`（不追加 `,no-resolve`，确保 Fake-IP 模式下域名流量能正确触发本地 DNS 解析并命中 GeoIP 直连，防止非直连域名直坠 MATCH 漏网之鱼）；Sing-box 编译为 `{ geoip: [<code>], outbound: <target> }`。
  - `process-name`：Clash 编译为 `PROCESS-NAME,<NAME>,<TARGET>`；Sing-box 编译为 `{ process_name: [<name>], outbound: <target> }`。
  - `ip-cidr`（兼容 `ip-cidr6`）：Clash 编译为 `IP-CIDR`，Sing-box 编译为 `ip_cidr`。
  - `domain` / `domain-suffix` / `domain-keyword` / `geosite`：按各内核原生路由键双端精准对齐。
  - `match` / `final`：编译为末尾兜底规则（Clash `MATCH` / Sing-box `action: route`）。
  - **目标出站名净化**：引擎自动净化目标字符串中携带的 `,no-resolve` 后缀（如 `🎯 全球直连,no-resolve`），提取纯净策略组名作为出站 tag，并在 Clash IP-CIDR 规则中保留该修饰符，同时防止 `,no-resolve` 污染 GEOIP 规则导致 Fake-IP 域名分流击穿为漏网之鱼。
- **语义化 DNS 与防污染编译 (`dnsConfigJson`)**：
  - 支持语义化 DNS 配置（`enable`、`fakeIp`、`directDns`、`proxyDns`、`ipv6`）及经典 Clash DNS 格式自动归一化。
  - 当 `fakeIp: true` 时，Clash 输出 `enhanced-mode: fake-ip` 与 `fake-ip-range`；Sing-box 输出 `dns_fakeip` 服务器定义、`fakeip` 范围（`198.18.0.0/15`）及 A/AAAA 查询劫持规则；国内 DoH DNS 直连，国外 DNS 走代理节点解析，根除 DNS 污染。

## 4. 实时节点镜像协议

### 4.1 Master REST 与访问路由

管理员接口统一挂在 `/api/v1/admin/mirrors`：

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/admin/mirrors` | 查询镜像站及节点能力摘要 |
| `GET` | `/api/v1/admin/mirrors/:id` | 查看镜像站详情；不返回分享 Token 或其哈希 |
| `POST` | `/api/v1/admin/mirrors` | 创建镜像站；`SHARE` 模式仅在响应中返回一次明文 Token |
| `PATCH` | `/api/v1/admin/mirrors/:id` | 更新镜像配置；保存成功后撤销该镜像的活动任务 |
| `DELETE` | `/api/v1/admin/mirrors/:id` | 删除成功后撤销该镜像的活动任务 |
| `POST` | `/api/v1/admin/mirrors/:id/rotate-share-token` | 轮换分享 Token；保存成功后旧地址失效并撤销活动任务，新 Token 仅在本次响应返回 |
| `POST` | `/api/v1/admin/mirrors/:id/test` | 经指定节点执行 30 秒预算的 HEAD 测试；收到上游响应头即结束探测，成功取得响应不等于上游状态码为 2xx |

实时访问路由不使用 API 前缀，避免被 SPA fallback 接管：`GET/HEAD /mirror/:slug` 及其 `/*path` 路由由镜像配置决定鉴权；分享地址为 `GET/HEAD /mirror/share/:token` 及其 `/*path` 路由。静态 `share` 前缀必须先于 slug 通配路由登记，避免分享 Token 被误当作普通路径。

- `ADMIN`：仅管理员可访问。`PUBLIC`：无需登录，但只能访问配置好的上游。`SHARE`：必须携带当前有效 Token，管理员身份不代替分享 Token；数据库只保存 SHA-256 哈希，拒绝缺失、猜测、已过期及已轮换的 Token。未知访问模式默认拒绝。
- `enabled=false` 阻止非管理员访问；管理员仍须满足当前访问策略。`PUBLIC/SHARE` 使用进程内计数，按镜像 ID 与来源 IP 限制为每 60 秒 60 次，超限返回 403。节点须在线、使用 WS/WSS 且宣告 `mirror_proxy`，否则拒绝启动；HTTP 轮询节点不承载实时镜像。
- 配置更新（包括禁用、访问策略变更）、删除和 Token 轮换持久化成功后，活动代理流及管理员 HEAD 测试统一按 `REVOKED` 结束；保存失败不提前撤销。访问配置读取期间若发生撤销，Master 重读配置，避免用旧授权启动新流。活动分享流到达 Token 到期时间时按 `TOKEN_EXPIRED` 结束。

目标 URL 由保存的基址、已解码路径和原始查询参数拼接。兼容 Express 通配路径数组，各路径段重新编码；拒绝目录穿越、多重编码逃逸、控制字符、反斜杠及绝对 URL，客户端不能覆盖 scheme、host 或 port。原始查询参数保留，不将分享 Token 或完整请求 URL 写入镜像请求日志。

仅支持 GET/HEAD。请求头白名单为 `Range`、`If-None-Match`、`If-Modified-Since`、`If-Range`、`Accept`、`Accept-Encoding`；响应头白名单为 `Content-Type`、`Content-Length`、`Content-Range`、`Accept-Ranges`、`ETag`、`Last-Modified`、`Cache-Control`、`Expires`、`Vary`、`Content-Encoding`。请求与响应均剔除 `Connection` 额外点名的逐跳字段，不转发 Cookie、Authorization、Set-Cookie 或代理认证头。Agent 使用固定 User-Agent，不自动请求 gzip 或解压上游响应；压缩字节与 Content-Encoding 保持一致。上游 206、304、404、416、500 等最终 HTTP 状态码按原值透传，HTTP 错误状态本身不等同于传输失败；HEAD、204、304 不向浏览器输出正文。

### 4.2 Master-Agent WS 消息与收尾

Agent 心跳的 `capabilities` 含 `mirror_proxy` 才表示支持镜像代理。旧 Agent 缺少该能力时仍可承载其他业务；日志诊断与轮转分别由 `singbox_log_capture`、`agent_log_rotation` 独立表示。既有镜像消息结构保持不变：

```json
{ "type": "mirror_request", "data": { "taskId": "...", "method": "GET", "url": "https://github.com/...", "allowedHosts": ["github.com", "objects.githubusercontent.com"], "requestHeaders": {}, "timeoutMs": 600000, "maxBytes": 268435456 } }
{ "type": "mirror_cancel", "data": { "taskId": "..." } }
{ "type": "mirror_response_headers", "data": { "taskId": "...", "statusCode": 200, "headers": {}, "contentLength": 123, "finalHost": "github.com" } }
{ "type": "mirror_response_end", "data": { "taskId": "...", "bytes": 123, "success": true } }
{ "type": "mirror_error", "data": { "taskId": "...", "code": "REDIRECT_BLOCKED", "message": "safe error" } }
```

正文使用 WS 二进制帧，不做 Base64：前 2 字节为大端序 `taskId` 字节长度，随后是 UTF-8 `taskId`，剩余内容为 body chunk。task ID 长度为 1～128 字节，Agent 单个正文分片不超过 32 KiB。Master 忽略长度损坏、未知 task ID 和跨节点帧，终态会话移除后不再接收该任务的迟到分片或事件。

Agent 在 WS 读循环内同步登记任务后再启动协程，使紧邻请求到达的取消帧可找到任务。超过 4 个活动任务直接返回 `BUSY`，不先派生无界等待协程；重复 task ID 返回 `DUPLICATE_TASK`。所有写帧复用既有连接写锁。读循环退出时取消连接上下文、关闭 WS、取消全部镜像任务并等待协程退出；镜像协程异常也回收登记与取消资源。

Master 在异步启动之前登记任务。正常结束、Agent 错误、超时、客户端关闭、写入失败、节点断线、撤销和模块关闭共用幂等收尾，清理计时器、响应监听器、排队分片及任务登记；代理请求的摘要写入与日志结算各触发一次。启动句柄迟到时立即停止，启动失败不遗留任务；连接仍可用时尽力发送 `mirror_cancel`，已断线时不承诺取消帧送达。日志仅记录站点/节点 ID、最终主机、状态、耗时、写入字节和错误码，不记录凭据或正文。

`mirror_response_end` 到达后仍须排空本流队列，HTTP 响应触发完成事件后才记录传输成功。HTTP 完成不代表客户端已落盘。进行中的流只存在内存，不跨 Master 重启恢复。

### 4.3 限额、安全与错误码

| 限制 | 当前行为 |
| :--- | :--- |
| 普通代理总预算 | Master 与 Agent 默认 10 分钟；Agent 允许请求指定更短预算，初始 DNS 与等待执行槽均计入；Master 的分享流预算还受 Token 到期时间限制 |
| 管理员 HEAD 测试 | 30 秒；取得上游响应头即收尾并取消剩余任务 |
| Agent 连接阶段 | 拨号及 TLS 握手分别最多 15 秒，等待上游响应头最多 30 秒，均受更短的请求上下文预算约束 |
| Agent 上游响应头 | 最多 64 KiB；超限以 `UPSTREAM_ERROR` 失败 |
| 正文大小 | 默认及最大 256 MiB；Agent 可接受更小的 `maxBytes`，Master 独立检查自身上限；HEAD 不读取正文，允许 Content-Length 元数据大于正文上限 |
| 单节点并发与重定向 | 最多 4 个活动镜像任务；最多跟随 5 次重定向 |
| Master 单流待发送缓冲 | 阈值 1 MiB，合计 Node HTTP 原生写缓冲与本流排队字节；写前及写后检查，超限立即取消本流并记录 `SLOW_CONSUMER` |

`response.write()` 返回 false 后仅暂存本流后续分片，收到 `drain` 才按原顺序继续写入。等待 drain 不暂停共享 WS 的消息消费；其他镜像流和心跳继续处理。总预算在等待浏览器排空期间仍有效，Agent 已结束并不会免除超时与客户端断开检查。Master 另外限制所有节点合计最多 16 个活动任务和 16 MiB 正文缓冲预留；每节点仍最多 4 个任务。容量在异步查询前预留，无等待队列，未完成的启动或 drain 仍占用槽，满载返回 `503/BUSY`。

目标 URL 与每次重定向均检查 HTTP/HTTPS、无内嵌凭据及允许域名；允许域名匹配自身与其子域，不接受相似后缀。Master 配置校验在生产环境要求 HTTPS；Agent 始终拒绝 HTTPS 重定向降级到 HTTP，并保持证书验证。Agent 在 URL 前检及实际拨号时解析 DNS，只要任一答案为非公网地址就拒绝整组结果，拨号仅使用该次已校验的具体 IP。拒绝 loopback、私网、链路本地、保留/组播地址、IPv4-mapped 私网及非公网 metadata 地址，避免混合答案或重解析绕过。生产实现不提供私网测试绕过开关。

流任务错误码按来源分组：

| 错误码 | 含义 |
| :--- | :--- |
| `INVALID_REQUEST`、`METHOD_NOT_ALLOWED`、`INVALID_URL` | Agent 拒绝无效任务、非 GET/HEAD 或非法 URL |
| `PRIVATE_ADDRESS`、`DNS_ERROR` | 地址校验失败或 DNS 查询失败 |
| `REDIRECT_BLOCKED`、`REDIRECT_LIMIT` | 域名不在允许范围、HTTPS 降级或重定向次数超限 |
| `BUSY`、`DUPLICATE_TASK` | Agent 活动任务已满或 task ID 重复 |
| `RESPONSE_TOO_LARGE`、`SLOW_CONSUMER` | 正文超过限制或 Master 本流待发送缓冲超过阈值 |
| `TIMEOUT`、`CANCELED`、`NODE_DISCONNECTED` | 预算耗尽、Agent 上下文取消或节点 WS 断开 |
| `REVOKED`、`TOKEN_EXPIRED` | 已保存的配置/Token 变更撤销活动任务，或活动分享流到期 |
| `START_FAILED`、`INVALID_RESPONSE` | Master 异步启动失败，或响应状态/头部/事件顺序无效；缺少响应头就结束按 `UPSTREAM_ERROR` 处理 |
| `CLIENT_DISCONNECTED`、`CLIENT_ERROR` | 浏览器连接关闭或 HTTP 写入失败 |
| `UPSTREAM_ERROR`、`UPSTREAM_READ_ERROR` | 上游请求失败（包括响应头超限、受控协程异常）或正文读取失败/截断 |

HTTP 入站鉴权及配置校验仍按既有 400/403/404/409 异常返回，并不承诺上述流错误码。流启动后，尚未向浏览器发出 HTTP 头部时，Master 自身总计时器超时返回 504，活动流撤销/Token 到期返回 403，其他流错误（包括 Agent 上报的 TIMEOUT）通常返回 502，JSON 为 `{ message, code }` 且 `Cache-Control: no-store`。已准备但尚未发出的上游 Content-Length、Content-Encoding 等元数据会被清除；HTTP 头部已发出后直接关闭连接，错误码仅用于内部结算，不能再改写已发送状态或追加 JSON。客户端已经断开时仅清理和记录。

Master同时最多16个活动任务，每节点最多4个；异步查询开始前预留每流1MiB正文缓冲，总预算16MiB，无等待队列。取消但启动尚未返回、等待drain仍占用槽；容量不足返回503/BUSY。每流最多1024个排队分片，复制到独立Buffer避免视图保留大帧。限频60次/60秒按站点、IP、站点/IP及已登录用户分别执行。

### 4.4 本地回归证据与验收边界

2026-11-17 本地定向回归：Server 镜像域 3 个套件、66 项测试通过，覆盖真实 Nest GET/HEAD 分享路由、三种访问策略、Token 轮换/撤销/到期、路径与头部、流控和幂等收尾，并直接验证既有 Gateway 的分片路由。Go `internal/mirror`、`internal/ws`、`internal/poll` 测试通过，其中 mirror/ws 连续 3 轮通过；受控 HTTP/TLS/WS 服务与注入式解析/拨号覆盖重定向、DNS 重解析、限额、上下文取消、分片顺序、心跳及协程退出。定向 ESLint、Go vet 与 Server `tsc --noEmit` 均通过。

追加创建/更新真实SQLite、全局容量与三个真实子进程重启回归后，镜像域为6套件173项通过。上述证据限于本地受控测试与依赖注入，不代表真实外部节点出口、GitHub 现网下载、部署环境或生产验收完成，也不替代全量六门禁。相关未完成验收继续保留在既有镜像专项计划中。

---

## 5. 标准代理池协议（统一授权与上游中继）

面向爬虫与脚本的标准代理池使用独立 ProxyKey，不暴露账号密码、订阅 UUID/Token 或上游秘密；流量共享用户/订阅配额，线路权限仍受套餐与额外授权约束。

### 5.1 显式端点、统一授权与容量

- `Line.proxyPoolEnabled=true`、ACTIVE、真实有效入口和 MIXED 协议才参与；支持 `DIRECT` 本机直出与 `RELAY + UPSTREAM_NODE` 上游中继，其他中继/EXTERNAL/单HTTP/SOCKS不参与。新增线路开关默认关闭，上游入口必须 `params.usersEnabled=true`。
- `ProxyPoolAccessService` 批量解析用户、有效套餐快照/额外授权、Key、线路/上游状态，列表、导出、Agent注入共用此解析和绑定分配，不按协议自动注入Key。私有线路仅额外授权可用，公共线路须满足 ALL/TAGS/EXPLICIT。有效权益含ACTIVE/CANCELED剩余期限、未耗尽、账号启用与邮箱策略；缺有效套餐明确拒绝。
- 入口节点禁用、全局publicLinesEnabled关闭、源禁用/节点缺失/到期/耗尽/不可表达出站均不交付。OFFLINE单独显示，不等于权限不可用或已部署；列表表示期望配置资格，不宣称Agent已应用。
- 每用户最多20Key；每节点最多512个Key-Line绑定，先过滤资格再按Key createdAt/id、Line createdAt/id稳定分配，不受sortOrder影响。被排除候选显示CAPACITY_EXCLUDED，管理总览显示used/limit/excluded；列表/导出不能把未分配凭据标可用。
- 地址/端口继承入口或显式覆盖，IPv6加方括号。TLS仅向标准客户端提供HTTPS代理，普通SOCKS5不支持TLS入口；text不能表达TLS所以拒绝该端点，JSON提供能力与TLS/SNI，URI保留https://。

### 5.2 派生登录名、白名单与账务

- **BREAKING CHANGE**：裸 `pk_<24hex>` 仅为Key原始标识，不再接受新连接。实际登录名为 `pk_line_` +规范Base64URL JSON `[原始Key用户名,lineId]`（UUID、长度≤255、无冒号），每端点由服务端导出；Key ID/密码/exportToken保留，用户须重新导出旧脚本。
- 仅为当前用户有权限且容量已分配的入口注入派生用户名/密码；订阅用户及内部探针凭据保持隔离，ProxyKey仍不参与订阅设备数量限制，不新增套餐级用户速率承诺，物理端口限速仍沿旧链路。
- 来源IP白名单使用实际派生用户名和入站tag，logical/and内层invert拒绝不允许来源。拒绝规则放在中继转发前，不误伤其他Key/订阅用户，出口明确指定上游，无DIRECT故障兜底。
- gRPC用户累计计数按派生身份独立注册，Master解码Key+lineId，验证属于上报节点入口，按线路倍率在既有短事务累计User/Subscription/ProxyKey、游标及遥测delta。新身份malformed/未知/跨节点不会回退节点首线路计费；旧裸Key迟到统计沿保留游标处理，不重置计数或重写历史账单，Key停用后的合法迟到统计仍结算。
- Key启停/密码/白名单、用户资格/授权、线路/上游状态和套餐匹配变更触发原配置失效与WS/HTTP下发；到期由既有巡检处理。新连接撤销以Agent实际应用配置为准，网络分区不承诺即时撤销，也不承诺立即断开所有既有长连接。

### 5.3 API与导出v2

路径保持 `/user/proxy-pool/*` 与 `/admin/proxy-pool/*`，默认JWT/RBAC不变。Key管理仍提供GET/POST keys、PATCH/DELETE keys/:id、POST rotate-password/rotate-token；凭据响应no-store/no-referrer，禁止持久存入Web Storage。密码轮换不改线路用户名，Token轮换使旧拉取Token失效。

`GET /user/proxy-pool/nodes?keyId&lineIds`：绑定CurrentUser，返回 `{keyId:string|null,endpoints:[],excludedCount}`。缺省Key选创建最早的启用Key；无Key返回空列表，无权益返回403 `PROXY_POOL_ACCESS_DENIED`。keyId必须UUID；lineIds显式提供时须1~200个逗号分隔UUID、去重规范化，空/非法不扩大查询。

端点白名单字段：lineId/name/region/tags/protocol=MIXED、host/port、nodeId/nodeName/nodeStatus/online、lineType、routeKind=DIRECT|UPSTREAM_RELAY、status=AVAILABLE|CAPACITY_EXCLUDED、reason、tls/serverName、supportedProtocols、trafficRate和安全lastProbe及其派生延迟/时间/状态。列表不含密码、用户名、来源配置或上游凭据；旧延迟及配置过期记录不能显示为当前成功。

`GET /user/proxy-pool/export?keyId&lineIds&format=text|uri|json&protocol=socks5|http&token`：登录用户或有效exportToken二选一；Token所属用户每次重查权益、Key、线路权限及容量，不因持有Token绕授权。停用/非法Token401，指定他人Key不暴露详情，Key停用409 `PROXY_POOL_KEY_DISABLED`。

- 显式lineIds包含无权限/失效/容量排除/协议不兼容端点时409 `{code:'PROXY_POOL_SELECTION_UNAVAILABLE',lineIds}`；省略选择时只导出可分配兼容端点，无结果404，不默认为其他线路替换选择。
- JSON v2：`{version:2,generatedAt,key:{id,name,username},proxies:[...端点安全字段,username:实际派生登录名,password],excludedCount}`。顶层username只是原始标识，每个proxy才是登录凭据SSOT，代码示例必须消费它。
- URI每行`socks5://`、`http://`或`https://`真实端点凭据；text每行`host:port:实际用户名:密码`，IPv6方括号，TLS端点不输出text/普通SOCKS5。
- 所有导出no-store；text/URI排除数通过`X-Proxy-Pool-Excluded-Count`响应头提供，JSON在body提供。前端空选择不发默认全量请求，容量变化清理失效选择，不静默加入新线路。

`GET /admin/proxy-pool/overview` 保留凭据规模/流量/endpointCount/endpoints，并新增 `nodeCapacities:[{nodeId,nodeName,used,limit,excluded}]`；管理Key分页/启停/删除接口保持原路径与ADMIN限制。

升级顺序：停止旧Master→备份双库→追加迁移→升级Master/Web→核对Agent应用新配置→重新导出客户端。迁移仅新增开关并回填旧公开启用的有效DIRECT/MIXED，不开放中继、不删除Key/余额/游标；回滚配套数据库备份，不能仅降级前端。

## 6. 管理员线路凭据维护与合法订阅拨测

### 6.1 拨测账号

管理员设置增加 lineSpeedtestUserId: string | null（默认 null）；该字段不进入公开设置。通过既有用户查询选择实际 User.id，不能填写代理 UUID。保存与每次执行分别验证账号启用、当前邮箱策略、ACTIVE/CANCELED 剩余订阅权益、有效期、配额及线路授权，正常使用计划快照和额外线路授权。自建线路以真实用户 UUID/认证材料执行 Master 端 Mihomo URLTest，流量经过既有用户/订阅账务；不再生成隐藏系统测速用户，不自动借用其他账号。上游节点和 EXTERNAL 维持原有上游凭据。

手动、批量、定时仍使用异步202任务与 MASTER / MIHOMO_URL_TEST 口径。固定错误码为 SPEEDTEST_USER_NOT_CONFIGURED、SPEEDTEST_USER_UNAVAILABLE、SPEEDTEST_LINE_UNAUTHORIZED、SPEEDTEST_IDENTITY_CHANGED、SPEEDTEST_LINE_UNMETERED。前端只映射白名单本地化文案，不展示原始错误。排队快照绑定选择的身份；写回事务重验权益及认证材料，变更后不写成成功。正常流量增长不会使有效快照失效，耗尽配额则拒绝。

自建 Shadowsocks 共享模式没有逐用户统计身份，拨号前返回 `UNSUPPORTED / SPEEDTEST_LINE_UNMETERED`，不启动内核、不保存成功或伪造账号扣量；SS2022 multi-user 模式仍以所选账号派生身份正常测试。外部/上游资源直接测试仍使用其既有凭据，该限制针对自建入口的账号计量。普通托管 HTTP/SOCKS/MIXED 拨测与网关统一强制用户认证，不能因历史 `usersEnabled=false` 省略所选账号。

### 6.2 凭据维护接口

| 接口 | 行为 |
| :--- | :--- |
| POST /admin/lines/:id/credentials/rotate | ADMIN、UUID路径校验，返回202；创建或重试同一线路的维护式轮换，进行中重复调用沿用 operationId 与候选版本。停用线路拒绝发起。 |
| GET /admin/lines/:id/credentials/status | ADMIN；只返回 lineId、operationId、state、activeVersion、targetVersion、errorCode、failedStage、当前/原入口落地节点、entryStopConfirmed、accepted、deadlineAt、confirmedAt；不返回认证材料。 |

仅 PROTOCOL_PROXY / TARGET_LINE 自建中继适用。公开入口只由合法订阅身份组成；目标直连入站接受自己的合法用户和逐源线路中继身份，不把桥接源用户合并为目标直接访问资格。独立落地的共享 Shadowsocks 使用该源线路随机密码；共享目标 Shadowsocks 必须支持逐用户凭据，不能用目标公共密码伪装隔离。

### 6.3 维护状态与确认

通常按 STOPPING_ENTRY → APPLYING_LANDING → RESTORING_ENTRY → CONFIRMED 推进。变更节点或入站Tag时，先执行 STOPPING_PREVIOUS_ENTRY → RETIRING_PREVIOUS_LANDING，确认旧端点撤销后再进入常规流程。首次初始化入口保持停用，不接受旧固定凭据兼容分支。

每阶段120秒；错误进入FAILED，保留失败阶段及候选版本，期望停用入口，显式重试重新确认停止。超时或迟到回执必须匹配 operationId、阶段、预期配置版本、节点与期限才能改变状态。Master重启保留材料与阶段，但清空进程旧回执并重新下发配置对账。配置版本由现有 config_sync 提供；config_apply_result 只表示接受，heartbeat 中匹配 appliedConfigVersion、kernelRunning=true 且无运行错误才推进。

最终发送配置须证明对应阶段的入站撤销、落地认证或入口出站/路由关系；自定义覆盖接管 inbounds/outbounds/route 时不生成虚假成功。维护期间线路关键变更、节点地址/连通模式/高级覆盖、节点删除和Token轮换在写入事务内检查冲突。网络分区只能报告期望停用及未确认，不能承诺远端立即停机。

凭据保存在按源线路隔离的AES-GCM记录中，UUID/用户名指纹和实际落地节点、入站线路ID共同确认内部统计身份，不按字符串前缀豁免。撤销版本删除认证密文、保留统计指纹；普通合法拨测用户仍正常计量。配置错误、心跳错误与节点日志在进入回执跟踪/日志前按实际下发秘密脱敏；按发生配置版本保留有界历史（最多4096份、秘密文本总计8MiB），未知或已淘汰配置版本只保留安全摘要，不把延迟日志套用新版本秘密集合。

### 6.4 落地拒绝计数与脱敏告警

沿用 Agent 的 log_report/轮询日志，不新增消息或外部告警服务。Master 只从已捕获配置中登记实际使用受管凭据的落地入站，按 nodeId、configVersion、真实 Tag、监听端口及协议匹配；共享 TARGET_LINE 按目标入站线路归组，不能把失败身份猜成某条源线路。

已知 SINGBOX WARN/ERROR 拒绝分支（VLESS 未知 UUID、VMess 认证首包 bad request、Trojan 无回退认证首包、TUIC 未知用户/令牌不符、Naive authorization failed、SS2022 invalid request）只生成固定 SERVER/WARN/LineCredentialAuth 摘要。摘要含 event=relay_landing_auth_rejected、nodeId、lineId、port、protocol、configVersion、count 和 windowStartedAt/windowEndedAt；不保存原始错误、尝试的 UUID/密码、来源 IP 或 URL。首次拒绝立即告警，之后30秒合并增量，5秒维护扫描刷出到期窗口，停机强制刷出；最多1024桶，容量淘汰先结算未发增量。

计数要求 Agent 提供 agentInstanceId/sequence，按进程内最多4096事件、2分钟窗口去重。未知配置、不匹配入站、普通网络/TLS/超时错误、缺失事件身份均不计数。现有内核 Hysteria2 认证失败可走静默 HTTP/3 伪装分支，无法从日志准确统计；没有告警不表示没有拒绝。该观测沿用日志采集/队列的有限容量和尽力投递，不承诺跨 Master 重启或日志丢失后的精确审计账本。

### 6.5 真实两跳验收范围

`relay-path.native.spec.ts` 以 VMess 为代表，对 PROTOCOL_PROXY 与 TARGET_LINE 各运行真实 Sing-box entry/landing 两个进程及真实 Mihomo。业务配置由实际 SubscriptionService、AgentService、LineCredentialsService 和全量迁移的临时双库生成，仅隔离统计 API 端口；业务认证及路由保持原样。覆盖真实 HTTP 204、入口撤权、跨线错配、轮换后旧入口拒绝和无 DIRECT 回退；独立合法订阅控制流在失败前后证明两端仍就绪。其它协议认证由独立落地 native 套件验证，不把一跳认证宣称为全部协议两跳已逐项实测。

### 管理端线路编辑与维护冲突

管理员线路列表和单条详情新增 `maintenance[]`，合并源线路与以它为目标的进行中或失败任务，独立于筛选和分页。元素仅含源线路 id、name、type、status、relayMode、targetLineId、stage、errorCode、entryStopConfirmed 和 dialPort。dialPort 为桥接中继当前配置拨号端口（落地地址覆盖端口、目标对外端口、目标监听端口依次优先），其他模式为 null，不代表运行确认。

PATCH 只改 name、tags、sortOrder 时无需重发配置。连接参数在维护中不可改；失败后仅在所有相关入口确认停线且事务内修正后的中继校验通过时允许保存，仍须显式重试维护。更换节点、目标、类型、模式、入站 tag 或删除在两种状态下均被保护。409 的 message 区分 LINE_CREDENTIAL_MAINTENANCE_IN_PROGRESS 和 LINE_CREDENTIAL_MAINTENANCE_FAILED，details.blockingLines 复用摘要。准备期间线路已被修改返回 LINE_EDIT_STALE。配置校验错误仅返回安全业务码。
