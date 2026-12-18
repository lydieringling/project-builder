# HTTP 接口契约

## 1. 文档定位

本文档是系统 HTTP API 的**约定性契约**：规定基础格式、认证、成功/错误信封、分页与排序、
并发与幂等、限流、字段严格性、写接口处理顺序，以及容易做错的**契约加强项**。

> **本文档的位置**：仓库根 `docs/`，**前后端共用**——它是前后端之间的接口约定。
> 前端要读的是本文档 + 《S01 需求文档》+ [api/](api/README.md)（逐接口的请求/响应结构）。

- 业务需求以 [S01-需求文档.md](./S01-需求文档.md) 为准。
- **逐接口的字段与响应结构在 [api/](api/README.md)**（`A01`–`A11`），本文档不重复。
  两者冲突时：**约定**以本文档为准，**字段与结构**以 api/ 的实测为准，冲突即缺陷、应修文档。
- 容易做错的契约加强项在 §5 汇总（"项"列写 `A0x` 表示该条对应 api/ 里的域文档）。

> 当前工作区基线（2026-12-18）为 83 个业务端点和 4 个健康端点，迁移版本为 18。字段和错误码以本文及 A01–A11 为准。 [文档总览](README.md)

## 2. 公共约定

### 2.1 基础格式

- 基础地址：`/api/v{API_VERSION}`，当前为 `/api/v1`。
- JSON 请求与响应使用 `application/json`；文件上传使用 `multipart/form-data`（附件、头像上传）。
- JSON 字段统一 `snake_case`。
- ID 使用标准 36 字符带连字符的小写 UUID 字符串。
- 日期使用 `YYYY-MM-DD` 自然日；瞬时时间使用 UTC ISO 8601，例如 `2026-09-30T04:00:00Z`。
- 成功写响应包含对象 `id` 与最新 `updated_at`。

**实测样例**（`updated_at` 为 `Z` 结尾的 UTC ISO 8601，无小数秒）：

```json
{
  "data": {
    "id": "01a1290b-0ae8-7046-9106-30f2d07815af",
    "username": "wire_113911",
    "email": "wire_113911@example.com",
    "display_name": "Wire",
    "status": "active",
    "system_role": "member",
    "timezone": "UTC",
    "reminder_enabled": true,
    "last_login_at": null,
    "updated_at": "2026-10-11T03:39:11Z"
  }
}
```

> **实现说明**：`id` 为 UUIDv7，其前缀包含毫秒时间戳，因此同一毫秒内生成的
> ID 字典序也保持时间有序。客户端不应解析 ID 内容。

### 2.2 认证

- 业务接口默认要求登录。
- 登录成功后使用 **HttpOnly** 会话 Cookie；会话数据存放 Redis，Cookie 不直接承载权限数据。
- Cookie 属性：`HttpOnly`、`SameSite=Lax`、`Path=/`；`Secure` 由 `security.secure_cookies` 控制，
  生产环境必须为 `true`。
- 密码会话 Cookie 值为不可预测的 64 字符十六进制随机令牌（256 位熵）。OpenAuth 会话使用相同熵的令牌和独立的 `oa_` 前缀与 Redis 命名空间，旧版服务只识别原有密码会话。
- 未登录返回 `401 Unauthorized`；无权访问返回 `403 Forbidden`。

**两层校验**（必须理解，否则会误判行为）：

1. **会话网关**（`httpapi.SessionGateway`）只检查 Cookie **是否存在**。缺失时直接返回 401，
   不查 Redis。这使 Redis 不可用时业务端点仍能给出明确错误，而不是全部 401。
2. **端点**（`auth.Service.CurrentUser`）读取 Redis 校验会话有效性，并回数据库读取用户。
   伪造的 Cookie 会通过网关但在这一步返回 401。

会话有效性**每次请求实时从数据库读取**，因此：

- 用户被停用后，其既有会话立即失效（无需会话失效广播）。
- 用户角色变更立即生效。

成员订阅由独立进程消费平台接口，Worklane 无对应 HTTP 读取入口。业务请求的操作者始终是本地用户。登录与本人绑定契约见 [A01](api/A01-auth.md)、[A02](api/A02-users.md)。

OpenAuth 配置探测、登录启动、快登、回调和确认可在没有 Worklane Cookie 的情况下到达认证处理器。确认受一次性短时事务和发起时的浏览器及会话指纹约束。普通登录允许匿名核对，换号、绑定和解绑须验证当前 Worklane 会话。统一登录成功后用相同属性的 HttpOnly Cookie 下发业务会话，Redis 记录登录来源及绑定标识。采用 OpenAuth 的会话每次请求复查本地绑定和用户状态。 [认证流程](api/A01-auth.md#6-openauth-普通登录和平台快登) · [本人绑定](api/A02-users.md#10-本人-openauth-绑定)

### 2.3 成功响应

单对象与写操作：

```json
{
  "data": {
    "id": "uuid",
    "updated_at": "2026-09-30T04:00:00Z"
  }
}
```

列表：

```json
{
  "data": [],
  "pagination": {
    "page": 1,
    "page_size": 20,
    "total": 0,
    "has_next": false
  }
}
```

- `data` 为列表时，空列表序列化为 `[]` 而**不是** `null`。
- `has_next` 由服务端统一推导：`page * page_size < total`。

### 2.4 错误响应

```json
{
  "error": {
    "code": "project_not_found",
    "message": "Project not found",
    "fields": {
      "project_id": "The project does not exist or is not visible."
    },
    "request_id": "5d96353a3b75b7ce2371cbfa004f5e5a"
  }
}
```

- `code`：机器可读错误码，客户端据此分支。
- `message`：面向人的**英文**描述。中文描述只用于服务端日志。
- `fields`：字段级明细，仅校验类错误存在；`422` 无明细时输出 `{}`，其余省略。
- `request_id`：与响应头 `X-Request-ID` 一致，便于前端反馈问题。

**实测样例**（未登录访问 `/api/v1/auth/me`）：

```json
{
  "error": {
    "code": "authentication_required",
    "message": "Authentication is required.",
    "request_id": "5d96353a3b75b7ce2371cbfa004f5e5a"
  }
}
```

#### 错误码表

| HTTP | 错误码 | 使用场景 |
| --- | --- | --- |
| `400` | `invalid_request` | 请求本身不合法（JSON 语法错误、分页越界、未知筛选/排序字段） |
| `400` | `invalid_date_range` | 结束日期早于开始日期 |
| `401` | `authentication_required` | 未登录或会话失效 |
| `401` | `invalid_credentials` | 凭据错误。**不区分**账号不存在与密码错误 |
| `403` | `permission_denied` | 已登录但无权操作；也用于停用用户登录 |
| `404` | `resource_not_found` | 对象不存在或不可见 |
| `404` | `user_not_found` / `group_not_found` / `project_not_found` / `task_not_found` / `attachment_not_found` / `avatar_not_found` / `reminder_not_found` / `registration_request_not_found` | 域内精确不存在 |
| `409` | `conflict` | 状态、重复或并发冲突 |
| `409` | `duplicate_member` | 重复成员关系 |
| `409` | `version_conflict` | `expected_updated_at` 不匹配 |
| `413` | `file_too_large` | 文件超过限制 |
| `415` | `unsupported_media_type` | 媒体类型不支持 |
| `422` | `validation_error` | 字段校验失败，带 `fields` |
| `429` | `rate_limited` | 超出全局限流；响应带 `Retry-After`（秒）。语义见 §2.8 |
| `500` | `internal_error` | 未预期服务端错误 |

错误不得暴露密码、令牌、数据库语句、内部堆栈或物理路径。

> **实现保障**：`httpapi.problem.go` 用一张显式映射表覆盖全部错误码，
> 并由 `TestEveryDomainErrorConstantIsMapped` 与 `TestErrorCodesAllHaveStatusAndMessage`
> 断言"每个错误码都已登记状态码与对外文案"。新增错误码时若漏配，测试立即失败。
> 未识别的错误统一兜底为 500 `internal_error`。
>
> 本表与 `domain/errors.go` 的常量**逐条对应**（`CodeAttachmentNotFound`、
> `CodeReminderNotFound` 已于 2026-10-12 补登本表）。

### 2.5 分页、筛选和排序

列表接口统一使用页码分页：`page` 从 `1` 开始，默认 `1`；`page_size` 默认 `20`、最大 `100`。
服务端拒绝非法页码与未知筛选/排序字段。排序必须稳定，同字段时使用 `id` 作为次级排序。

参数较多的查询接口使用 `POST .../query`，请求体为 `application/json`，避免与同一资源的
创建 `POST` 路由冲突。可选筛选字段可省略，分页字段省略时使用默认值。

> **实现约束**（承接《B01-Go服务端架构设计.md》5.4）——已在 Groups / Projects / Tasks 落地：
>
> - 分页在 SQL 层 `LIMIT/OFFSET` 完成，不全量载入内存后切片；
> - `page >= 1`、`1 <= page_size <= 100` 由服务端**强制校验**，
>   越界返回 `400 invalid_request` 并带字段明细，**不做静默夹取**
>   （静默纠正会让客户端误以为参数生效）；
> - 排序字段必须在白名单内，未知字段返回 `400 invalid_request`；
> - 排序子句由 `listquery` 统一生成，并**始终追加限定名 `id`** 作为次级键。
>   限定名（如 `g.id`）是必需的：列表查询普遍带 JOIN，多张表都有 `id` 列，
>   裸 `id` 会被 PostgreSQL 判为 `ORDER BY "id" is ambiguous`（42702）。
> - 列表的 `pagination.total` 必须与筛选条件一致：计数查询与列表查询
>   必须复用**同一套**筛选构造，否则会出现"total 与实际条目数不符"。

### 2.6 写入、并发和幂等

- 创建、更新、归档、删除和状态变更执行身份、参数、权限和领域校验。
- 更新核心对象**必须**提交 `expected_updated_at`；版本不一致返回 `409 version_conflict`。

> **契约加强项**：把 `expected_updated_at` 定义为**可选**、省略即跳过校验，
> 使版本协议静默退化为 last-write-wins。本系统将其设为**必填**
> （缺失返回 `422 validation_error`），覆盖 PATCH 类端点、DELETE 任务与归档项目。
> 客户端必须先读取对象拿到 `updated_at`，再提交更新。
- 版本校验必须是**原子比较并交换**：把版本条件放进写语句本身，而不是先读后写。

```sql
UPDATE projects
   SET name = $1, updated_at = now()
 WHERE id = $2 AND updated_at = $3
RETURNING id, updated_at;
```

- `RowsAffected() == 0` 时再补一次**纯存在性查询**，区分"不存在"（404）与"版本冲突"（409）。
  该查询不得复用带身份参数的查询——传入空 UUID 会触发 `22P02` 并退化为 500。

#### 2.6.1 `Idempotency-Key` 语义

任务复制 `POST /tasks/{task_id}/copy` 的 `Idempotency-Key` 可选；提供时按下述语义处理：

| 情况 | 状态码 | 说明 |
| --- | --- | --- |
| 首次请求 | `201` | 确实创建了副本 |
| 重复请求（同 key、同用户、同任务） | `200` | 返回既有副本，**不再创建** |

用状态码区分"确实创建"与"重放"，是因为两者都会返回 2xx，仅凭成功无法判断是否产生了新对象。

幂等键作用域为 `tasks.copy:<task_id>` 且包含用户，因此同一 key 用在**不同任务**上互不影响、
不同用户的相同 key 也互不影响。记录持久化在 `idempotency_keys` 表，
唯一约束 `(user_id, scope, idempotency_key)` 是并发下的最终保证。

工作组创建申请 `POST /group-creation-requests` **必须**提供非空白、最多 200 Unicode 码点的 `Idempotency-Key`，否则 422 validation_error。作用域为 `(user_id, group_creation_requests.create, key)`，与任务复制分离；首次 201、重放 200，返回同一申请的当前状态。申请、幂等映射和审计原子写入；同 key 终态后也不能新增申请。复用 key 不修改原内容，重新申请须换 key；不同 key 的同名 pending 申请返回 409。字段校验仍先于幂等回读，错误细节见 A03 §14。

工作组创建审核必须携带 `expected_updated_at`，缺失/非法为 422；待审状态和版本在同一事务中比较，版本冲突 409 version_conflict、已终态 409 conflict。审批响应丢失后按申请 id 核对，不用直接创建补偿。

#### 2.6.2 派生字段与时间精度

查询派生字段与持久化汇总字段须区分。下列查询派生字段不持久化，客户端不得写入：

| 字段 | 所属 | 规则 |
| --- | --- | --- |
| `overdue_task_count` | Project | `end_date < 今天` 且状态为 `not_started` / `in_progress` 的任务数 |
| `is_overdue` | Task | 同上，按用户时区计算"今天" |
| `is_overdue` | Project / PlanProject | 有期限、无任务且活动状态为未开始或进行中的项目，结束日早于业务日时为真 |
| `owner` / `can_upload_attachment` | 项目相关投影 / 项目与任务详情 | 当前持有者的可见信息，以及当前目标的只读上传能力 |
| `membership_role` / `membership_status` | Group / Project / Task | 当前请求者在该对象中的成员角色；非成员时为 `null` |

项目状态在有任务时由完整任务树汇总，无任务时可手工维护和按业务日自动开始。有期限项目和任务返回有效百分比，无期限项目和任务的 `progress` 与 `end_date` 为 `null`。`has_tasks`（项目）、`has_children`（任务和计划任务）为持久化只读结构标志，未删除但已取消的下级仍计入结构判定。`precise_progress` 为内部字段。详细规则见 S01 §5.4.1。

非叶子任务或有任务项目的普通状态/进度写入返回 `422 validation_error`。无期限项目提交手工状态时用 `fields.status` 报告汇总约束，提交百分比时用 `fields.progress`。有期限项目和非叶子任务继续用 `fields.progress` 报告汇总约束。项目解除归档复用 `PATCH /projects/{id}`，请求仅包含非 `archived` 的 `status` 与 `expected_updated_at`。详见 A04。

任务变更、祖先与项目汇总在同一事务中提交，读取不写库。相关祖先/项目的 `updated_at` 也可能推进，祖先 `updated_by` 记录触发汇总的用户；旧版本保存可能返回 409，客户端需刷新对象。状态筛选、排序、total 和分页均基于最终有效状态，不能仅在前端列表中重算。

`updated_at` 使用**带亚秒精度**的 UTC ISO 8601（如 `2026-10-11T04:30:54.047739Z`）。
必须保留亚秒精度：客户端把 `updated_at` 原样回传作为 `expected_updated_at`，
若对外只渲染到秒，回传值会丢掉微秒部分，原子 CAS 的等值比较必然失败
（表现为"刚读到的版本立刻被判为冲突"）。
- 可重试操作使用 `Idempotency-Key`，不得产生重复成员、提醒、上传或状态副作用。
- **提醒计划同步、审计记录与业务写在同一个事务里**（见 §2.6 与 [api/A09](api/A09-audit.md)）；提醒派发与文件收尾仍在事务提交之后，
  因为它们是外部副作用，不得进入请求路径（需求文档 §9）。

### 2.7 请求体字段严格性

> **契约加强项**。

请求体中出现契约**未定义**的字段时返回 `422 validation_error`，并在 `fields` 中指出该字段。

理由：早期实现的校验元数据对 JSON body 静默失效，客户端把 `expected_updated_at`
拼错成 `expected_update_at` 时会被静默忽略，版本协议退化为 last-write-wins 且无任何提示。
显式拒绝让这类错误立即暴露。

同一请求体出现多个 JSON 值（`{...}{...}`）同样返回 `400 invalid_request`。

### 2.8 限流

服务在中间件链最外层做**全局限流**（按连接的来源地址分桶的令牌桶，单实例内存态），
超过额度返回：

```json
{"error":{"code":"rate_limited","message":"Too many requests.","request_id":"..."}}
```

响应头带 `Retry-After`，值为"再等几秒就有额度"的上取整秒数（至少 1）。

要点（配置键与口径见《B03-配置与运行.md》3.8）：

- **覆盖全部路径**，包括 `/healthz`、版本前缀下的所有端点、未命中路由的 404/405，
  以及登录/注册这类未登录端点——口令尝试正是最需要挡的场景。
- **按来源地址分桶**，不按用户或会话；同一 IP 的不同连接共用一个桶（端口不参与）。
- **不读取 `X-Forwarded-For`**：该头可被客户端伪造，用它会给出一个"看起来有防护、
  实则换一个头就绕过"的假象。反向代理之后所有请求会落到同一个桶。
- 默认额度**刻意宽松**（3000 次/分钟、突发 300），正常交互与端到端验收都不会碰到；
  它挡的是脚本化高频刷取。被测环境需要复现 429 时把 `ratelimit.burst` 调小即可。
- 限流拒绝走统一错误信封，与其它错误码同形；客户端应当尊重 `Retry-After` 而不是立即重试。


## 3. 端点总览

> **逐接口的请求/响应数据结构不在本文档**：它们在同目录的 `api/`（`A01`–`A11`），
> 每个端点的方法、权限、路径/查询参数、请求体、响应字段、错误码与边界都在那里。
> 本文档只保留**约定性叙述**（信封、认证、分页、并发与幂等、限流、字段严格性、处理顺序、契约加强项）。
> 公共资源表示（用户 / 项目 / 任务的规范化字段）见 [api/README.md](api/README.md)。

| 域 | 端点数 | 逐接口明细 |
| --- | --- | --- |
| Health | 4 | [api/README.md](api/README.md) 的"健康检查"一节 |
| Auth | 12 | [api/A01-auth.md](api/A01-auth.md) |
| Users | 12 | [api/A02-users.md](api/A02-users.md) |
| Groups | 18 | [api/A03-groups.md](api/A03-groups.md) |
| Projects | 9 | [api/A04-projects.md](api/A04-projects.md) |
| Tasks | 11 | [api/A05-tasks.md](api/A05-tasks.md) |
| Plan Views | 3 | [api/A06-plan-views.md](api/A06-plan-views.md) |
| Attachments | 8 | [api/A07-attachments.md](api/A07-attachments.md) |
| Reminders | 3 | [api/A08-reminders.md](api/A08-reminders.md) |
| Audit | 1 | [api/A09-audit.md](api/A09-audit.md) |
| Registration Requests | 2 | [api/A10-registration-requests.md](api/A10-registration-requests.md) |
| Insights | 4 | [api/A11-insights.md](api/A11-insights.md) |

合计 **83 个业务端点** + 4 个健康检查端点（共 87）。业务端点一律以 `/api/v1` 为前缀；
根级 `/healthz` 供容器/反向代理使用（无版本前缀）。

## 4. 写接口处理顺序

```text
认证 / 当前用户
  -> 请求与字段校验（绑定失败 → 400 / 422）
  -> 对象存在性与可见性（不存在 → 404）
  -> 权限判断（无权 → 403）
  -> expected_updated_at / Idempotency-Key（冲突 → 409）
  -> 领域规则（非法 → 400 / 422）
  -> 用例服务与事务写入（CAS + RETURNING）
  -> 同一事务：审计、持久化汇总、提醒计划同步（任一步失败一起回滚）
  -> 提交后：提醒派发 / 文件收尾（外部副作用，不得进入请求路径）
  -> 统一响应信封
```

API 层只负责请求解析、响应序列化与错误映射，不直接查询数据库或复制领域规则。

## 5. 契约加强项汇总

以下条目是**已知容易做错的地方**，实现与客户端都必须遵守：

| 项 | 强化内容 | 动机 |
| --- | --- | --- |
| 2.7 | 未知请求体字段返回 `422` 而不是静默忽略 | 静默忽略会让版本协议悄悄退化为 last-write-wins |
| 2.5 | 分页与排序字段必须服务端白名单校验 | `sort` 校验后被丢弃、`page_size=500` 被接受，都属于"看起来生效了"的假象 |
| 2.4 | 错误 `message` 固定为英文，中文只进日志 | 避免同一错误码出现语言不一致的对外文案 |
| 2.2 | 会话令牌必须是 256 位随机值，不得用 UUIDv7 | UUIDv7 可预测，不适用于安全令牌 |
| 2.6 | 版本校验必须原子 CAS，不得先读后写 | 先读后写在并发下两个请求都能通过 |
| A01 | 注册不自动登录，重复注册由数据库唯一索引保证 | 应用层检查存在竞争窗口 |
| 2.6 | `expected_updated_at` 为**必填**，缺失返回 `422` | 设为可选会让版本协议静默退化为 last-write-wins |
| 2.6.1 | `copy` 重放返回 `200`、首次创建返回 `201` | 两者都是 2xx，仅凭成功无法判断是否产生了新对象 |
| 2.6.2 | `updated_at` 必须带亚秒精度 | 客户端原样回传作为版本；截断到秒会让 CAS 必然失败 |
| A05 | `PATCH /tasks/{id}/dates` 只接受日期与版本字段 | 复用全量更新结构会让名称/状态/进度被"仅日期"端点意外修改 |
| A05 | 归档项目对其下任务**只读** | 权限判定只看任务成员关系、不看项目状态，归档后仍可修改 |
| A03–A05 | 组合筛选（`owner_id` + `assignee_id`）必须能命中 | 两个谓词压在同一 JOIN 行上会让组合筛选恒为空 |
| A02–A05 | 项目级不可见返回 `project_not_found`，任务级返回 `task_not_found` | 用同一错误码覆盖两种情况会让前端提示失准 |
| A02 | 资料更新拒绝"只有版本、无任何可改字段"的请求（422） | 无变更的写同样推进 `updated_at`，让其他客户端手里的版本无谓失效 |
| A02 | `GET /users/{id}` 的"不可见"与"不存在"使用同一错误码 `user_not_found` | 用 403/404 的差异会让任意登录用户把接口变成账号枚举器 |
| A02 | 头像上传**只推进 `avatar_updated_at`**，不推进 `users.updated_at` | 否则一次换头像会让个人资料表单的 `expected_updated_at` 无谓失效（409） |
| A02 | 头像下载每次重新校验可见性，`ETag` 用 `avatar_updated_at`；无头像返回 `avatar_not_found` | 头像 URL 不是带权限的长期链接；缓存必须随头像版本失效，且"用户可见但没头像"要与"用户不可见"区分 |
| A02 | 系统必须至少保留一个启用中的管理员，否则 409 | 管理员是唯一的管理入口，清零后没有任何接口可以恢复 |
| A02 | `POST /users/{id}/disable` 对已停用用户返回 409 | 与上一条同理：不让无变更请求推进版本，也不把"本来就已经停用"报成成功 |
| A02 | `is_overdue` / `overdue_task_count` 按**请求者时区**计算"今天" | 固定时区（服务器 UTC 或硬编码 UTC+8）会让不在该时区的成员看到错误的逾期标记 |
| A02 | 创建用户的端点**不接受** `system_role`，新账号固定 `member` | 允许在创建时直接指定管理员，就绕过了"至少保留一个启用中管理员"的判定与一次显式可审计的角色变更 |
| A02 | 管理员代建账号与自助注册**共用同一套实现**，不复制注册流程 | 两套实现迟早会在密码强度、归一化或唯一性检查上分叉，而这三项都属于安全边界 |
| A02 | 用户列表的"是否含停用账号"必须显式传 `include_disabled`，两个口径的 `total` 都与条目数一致 | 默认隐藏会让管理员以为账号消失了；而计数与列表各写一套筛选会出现 total 与实际条目数不符（第二阶段实测缺陷） |
| A02 | 重置密码**先判权限再查对象**，非管理员对任何 ID 都得到同一个 403 | 否则该端点会变成"账号是否存在"的探测接口 |
| A06 | 计划视图的查询参数**未知即拒绝**，且用 `project_*` / `task_*` 前缀消歧 | 拼错的参数名会被静默忽略，客户端以为筛选生效却拿到全量数据；而"持有者/状态"不加前缀时无法判断指的是项目还是任务 |
| A04–A05 | `role: owner` 解释为**转移持有者**（同事务先降后升），而不是"新增第二个持有者"；降级唯一持有者返回 403 | 持有者唯一，因此"设为持有者"只可能是转移。修复前的实现把该请求映射成"提升"，又在已存在持有者时拒绝，导致持有者**永远无法变更**，而错误文案却让用户"先转移持有者" |
| A03–A05 | **系统管理员对所有工作组/项目/任务放行**（含列表不再按成员关系过滤），且放行只豁免权限判定、不豁免状态规则与不变式 | 《S01》§4.1 要求管理员"处理异常数据"。放行若缺失，持有者离职/被停用后系统没有任何受支持的补救路径；而放行若无边界，管理员就成了可以绕过归档只读与唯一持有者的后门 |
| A03 | 工作组所有权用 `PATCH /groups/{id}` 的 `owner_id` 转移，并同事务改写 `group_members` 的 manager 行 | `groups.owner_id` 是组自身的治理属性而非成员角色（backend/docs/B02 §3.2.1）；两者是同一事实的两种表示，分开写会静默不一致 |
| A07 | 附件**没有独立权限**，完全继承项目/任务；逻辑删除后只对上传者、容器持有者与系统管理员可见 | 另立一套附件权限会立刻与项目/任务权限分叉；而"删除即对所有人隐藏"会让上传者自己也收拾不了自己传错的文件 |
| A07 | 彻底删除必须**先逻辑删除**（否则 409），且**先删对象再删行** | 前者避免误操作不可逆地销毁文件；后者是因为"对象没了行还在"可修复（删除是幂等的），"行没了对象还在"不可见且永远占着磁盘 |
| A07 | 配额按上传者统计并**计入已逻辑删除的附件** | 已删除的附件仍占磁盘；不计入的话，用户可以用"上传 + 逻辑删除"绕过配额 |
| 2.8 | 限流按**连接的来源地址**分桶，且**不读取 `X-Forwarded-For`** | 该头由客户端提供、可随意伪造；用它分桶等于让任何人换一个头就绕过限流，得到"看起来有防护"的假象。反向代理之后所有请求落到同一个桶，这是刻意的取舍（见 backend/docs/B04 §6 第 37 条） |
| A09 | 审计记录**与业务写在同一个事务里**，写入失败会让业务操作回滚 | 放在提交之后写，失败就只能记日志，留下"业务成功但记录缺失"且无法回滚的空洞；审计是需求文档 §5.8 的交付要求，不是尽力而为的日志（对比提醒派发） |
| A09 | 审计的成员变更记在**容器对象**上（`object_id` = 工作组/项目/任务），而不是成员行 | "这个项目上发生过什么"应当一次查询答完；成员行 id 是实现细节 |

### 5.1 邮箱验证重置密码

- 新增公开精确路径 `POST /auth/password-reset/request` 与 `POST /auth/password-reset/confirm`，前缀仍为 `/api/v1`；子路径不进入白名单。
- request 接收 `{email}`；格式错误 422，功能关闭/邮件关闭 503 `password_reset_unavailable`；其他账号状态一律 202 `{"data":{"status":"accepted"}}`。仅 active 且有邮箱、未冷却、未超配额的账号发信。
- confirm 接收 `{token,new_password}`；成功 204；无效/过期/已使用/撤销/冷却/停用统一 422 `password_reset_token_invalid`；形状和密码强度失败仍为 422 `validation_error`。功能关闭返回 503，邮件临时关闭不影响已发链接确认。
- 令牌为 32 字节随机数的 64 位 hex，数据库仅存 SHA-256；30 分钟有效、单次使用，最新链接撤销旧链接。请求端点默认每 IP 10 次/小时（令牌桶，0 关闭），超限 429，带 Retry-After；不信任 X-Forwarded-For。
- 每用户滚动 7 天内最多签发 5 次（发送失败也计数）；两次成功自助重置间隔至少 7 天。冷却和超配额请求仍统一 202，不发信也不新增计数。
- 自助与管理员重置均递增 `session_version`，旧会话下一次请求 401；旧会话缺字段按 0。管理员重置、邮箱变化、停用均撤销未使用令牌；事务锁顺序 users → tokens。
- 自助成功与密码更新同事务写 user/password_reset，changes 仅 `{source:self_service}`。日志、审计、错误和数据库不得包含原始令牌、密码或完整重置链接。
- 同步 SMTP 的计时差异为内部网络 MVP 已接受取舍；邮件发送失败仍统一 202。

### 5.2 本人附件查询

新增 `POST /api/v1/me/attachments/query`，登录用户查询本人上传且所属项目/任务当前可读的附件。管理员也仅查本人，不接受 `uploader_id`。使用标准列表信封、分页和附件排序白名单；权限筛选先于计数及 SQL LIMIT/OFFSET。响应在原附件对象上增加 `source`（所属项目/任务名称及只读状态）和 `permissions.can_delete/can_purge`；所有写操作继续调用原附件端点并实时重新校验权限。完整请求/响应见 A07 §8。

### 5.3 工作组目录与本人加入申请

登录用户可通过 A03 §12 搜索启用工作组的基本资料，及通过 §13 查询本人申请最新状态；两个接口使用标准列表信封、分页和排序白名单。目录中的组名/ID/说明可供非成员查看，但不改变组详情、成员、项目和组内计划的原有可见性。本人加入申请查询的申请人固定取会话，系统管理员也不得把此端点扩展为全局加入申请列表。字段与错误码以 A03 为准。

### 5.3.1 工作组创建申请与系统级审批

A03 §14–§18 新增五个端点。所有有效登录用户可提交、查询本人记录；只有系统管理员可全局查询或审核，原 `POST /groups` 同样只允许系统管理员。组所有者/组管理员不能审批新组；他们对已有组加入申请的原权限保留。

创建申请与加入申请分开：创建申请逐轮留痕，pending 不产生真实组，通过与申请人所有者/manager 成员行同事务落库；加入申请仍是每组每人一条最新状态。本人创建记录不暴露其他申请人或审核者身份，管理员投影的适用端点以 A03 为准；历史获批不形成永久组访问资格。直接创建及全局查询/审核越权为 403，他人申请详情与不存在统一 404 resource_not_found。审核者当前有效管理员身份与申请人账号事实在事务裁决点验证，停用申请人只能拒绝，不能批准。

### 5.4 提醒计划与生命周期

提醒保留三个现有端点，详见 [A08](api/A08-reminders.md)。业务与计划同事务，SMTP 在短授权事务提交后由后台执行。状态包括 pending、sending、sent、failed、unknown、skipped、cancelled、superseded、suppressed；skipped 为保留历史，当前全局邮件关闭不再产生 skipped。

新增 `cycle / plan_version / event_id / covered_by / can_retry / delivery_attempts`。列表和重试响应的 `delivery_attempts` 为 null；详情按既有收件人/管理员作用域返回尝试历史，无历史仍为 null。`snapshot` 为原始邮件/迁移证据 JSON，保留 `To / ToName / Subject / Body` 等原始键及业务版本；这是字段 snake_case 约定的显式不透明载荷例外，不应把它当可写 DTO。

客户端按 `can_retry` 展示按钮，但 POST 仍会复核周期、时效、资格及同日事实，可能返回 409。未知结果仅管理员运维入口处置，不新增公共计划维护或尝试重发端点。重试本身不执行 SMTP、不增加 attempts；只有获得发送授权才增加一次。普通 HTTP 成功响应不代表邮件已发送。

## 6. 变更规则

1. 契约变更必须先改本文档，再改代码；实现与文档冲突时以文档为准。
2. 新增端点必须同时补：请求字段约束、成功响应形状、全部失败状态码与错误码、
   并发与幂等语义，并在服务端文档中登记对应的测试覆盖维度。
3. 新增错误码必须同步更新 2.4 的错误码表与 `httpapi/problem.go` 的映射表；
   测试会断言映射完整性。
4. 不得用空路由或仅返回成功的占位实现冒充"已实现"。

## 7. 变更记录

| 日期 | 变更 | 原因 |
| --- | --- | --- |
| 2026-10-11 | 建立契约：公共约定（信封 / 认证 / 分页 / 并发与幂等 / 字段严格性）、错误码表、契约加强项汇总 | 接口先于实现定稿，"先改契约再改代码" |
| 2026-10-11 | 补写写接口处理顺序、版本 CAS 语义、幂等键与 `updated_at` 亚秒精度要求 | 并发与幂等是客户端最容易误用的部分 |
| 2026-10-11 | 修正"持有者转移"语义：`role: owner` 解释为同事务先降后升的**转移** | 原措辞会让客户端以为可以存在两个持有者 |
| 2026-10-11 | 明确系统管理员放行的边界；工作组所有权纳入可转移范围 | 管理员要能处理异常数据，但不得绕过归档只读与唯一持有者 |
| 2026-10-12 | 错误码表补 `attachment_not_found` / `reminder_not_found`；新增 §2.8 限流（`429` + `Retry-After`） | 契约表要与错误码实现逐条对应 |
| 2026-10-12 | 审计的写入时机由"提交后"改为**同事务**；新增 `GET /audit` 的参数、对象类型与动作枚举、脱敏约定 | 提交后写在失败时会留下"业务成功但记录缺失"且无法回滚的空洞 |
| 2026-10-12 | 审计动作白名单由 16 个收敛为 **13 个**（去掉 `reminder_sent` / `reminder_failed` / `reminder_skipped`） | 不留"登记了但没有产生点"的枚举 |
| 2026-10-13 | **结构调整**：契约只保留约定性叙述；逐接口的请求/响应结构移入 [api/](api/README.md)，公共资源表示移入 [api/README.md](api/README.md)；章号随之重排（原 §4 移出，原 §5–§8 变为 §4–§7） | 契约要能被前端长期依赖而不随接口数量膨胀；共用文档不记录任何一端的推进过程（推进与证据在服务端 `backend/docs/B05`、将来在前端 `frontend/docs/`） |
| 2026-10-21 | 状态口径对齐：W3 Mongo/GridFS 已落地、HTTP 契约未变；W4/W5 端点仍待写入本文后再实现 | 避免把已落地的 W3 继续写成“规划”，同时守住“契约先于实现”的边界 |
| 2026-10-21 | **W4 头像契约生效**：新增 `GET /users/{id}/avatar`、`POST/DELETE /me/avatar`；错误码补 `avatar_not_found`；业务端点 57 → 60（总数 64）；补头像缓存/版本/可见性加强项 | 头像实现与集成测试已完成；契约必须与实现同步，避免前端按旧文档拼 URL 或误用 `updated_at` |


## 8. Insights 只读投影（P04，现行）

新增 `GET /api/v1/insights/overview|reports|activity|report-items`，精确路由与字段以 [A11](api/A11-insights.md) 为准。统一data信封、登录与错误规则继续适用；无写入版本或幂等键。

四个端点共用查询白名单，未知/重复参数拒绝。报告以观察时区自然日形成半开UTC区间，as_of不能在未来，当前权限始终重新收敛。报告/概览整体返回不分页；动态/指标明细使用data内的items/next_cursor，cursor是偏移字符串，不是通用pagination或签名快照。日期范围校验实际返回400 invalid_request，fields指出字段。

覆盖元数据和未知点属于契约：coverage_start/complete/gaps区分完整与部分历史；series.open允许null。成员参与与组级去重不同。报告原始事件不整批输出；A09仍仅管理员。当前TaskState.can_edit为当前投影资格，历史快照默认false，不授予写权。逐字段与错误见A11。
