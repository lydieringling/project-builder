# Worklane — 前端

Worklane（Work Items & Layered Timelines）的前端，使用 **Vite 8 + React 19 + TypeScript 7 + MUI 9.5** 实现，
UI 骨架来自 MUI 官方 **CRUD Dashboard** 与 **Sign-in** 模板。

应用部署在内部网络，**不面向公网开放**。当前能力、全局约定及后续增强见
[文档总览](../docs/README.md)（统一统筹入口）。

> **本文件是前端的入口文档**（怎么跑、怎么测、代码怎么分层）。
> 仓库级总览见 [../README.md](../README.md)；前后端共用的文档（业务需求、HTTP 接口契约、逐接口详解）在
> [../docs/](../docs/README.md)；前端自己的设计与过程文档在 [docs/](./docs/README.md)。
> **下面所有命令都在本目录（`frontend/`）下执行**——`package.json`、`vite.config.ts`、`src/` 都在这一层。

## 当前状态

截至 2026-12-04，当前工作区包含有期限和无期限项目、个人和组内计划、可编辑甘特图、统计汇报、附件、提醒和账号管理。工作组支持加入、创建申请和管理员审核。 [最新本地验收](docs/F05-进度与验证记录.md)

- 两种有任务的项目按任务树汇总状态，有期限项目另有百分比。项目状态、归档和新建任务能力按 API 投影展示，任务保存后同步刷新项目。
- 计划页按卡片、统计入口、筛选和表格排列，任务沿父行分级编号。项目类型使用统一文本。甘特图按有期限项确定时间轴，无期限条在当前窗口内按开始日绘制。
- MUI 默认 Material Design 2、亮/暗主题、三级可收缩侧栏；React 19.3 / MUI 9.5 / X 9.15 / react-router 8.4 / Vite 8.3 / TypeScript 7 / Zod 4.6。
- API/types 覆盖 A01–A11，页面与大组件按路由加载。API_PROXY_TARGET 配置开发/预览代理，默认后端端口 8000。

2026-10-29 P03 验收：55 项模型断言、真实 API 生产页面 33 项记录断言、五档统计行宽度、自动筛选/空提示 10 项均通过，0 运行错误；触屏真机与真实输入法组词未单独验收。合并后 typecheck/build 与模型检查通过，未重跑浏览器；[F03 §9.6](docs/F03-运行与联调.md#96-甘特图日期进度编辑与页面更新验收)提供专用夹具/故障代理配方，[F05](docs/F05-进度与验证记录.md)保存阶段证据。

2026-10-29 提醒验收：pnpm typecheck / pnpm build 通过，生产构建连接真实 API，在 1440px 桌面和 390px 手机完成 16 场景、零运行异常；重试按钮依赖服务端 can_retry，unknown 联系管理员核实。配方见 [F03 §9.5](docs/F03-运行与联调.md#95-提醒计划与投递证据浏览器验收)。

2026-10-27 层级汇总验收记录：pnpm typecheck / pnpm build 通过，真实后端加构建后浏览器通过桌面和 390px 手机测试，零运行异常。层级汇总可复现脚本为 scripts/rollup-smoke.mjs；配方见 [F03 §9.4](docs/F03-运行与联调.md#94-层级汇总浏览器验收)，历史页面验证记录见 [F05](docs/F05-进度与验证记录.md)。构建仍有既有分块体积提醒，部署需启用压缩。

当前边界和未排期增强见 [文档总览](../docs/README.md)。

## 文档

实现前请先读文档。文档是权威来源，代码与文档冲突时应先修文档。

**共用文档**（前后端都读，位于仓库根的 `docs/`）：

| 文档 | 内容 |
| --- | --- |
| [S01-需求文档](../docs/S01-需求文档.md) | 业务需求与验收边界（**业务范围的唯一权威来源**） |
| [S02-HTTP接口契约](../docs/S02-HTTP接口契约.md) | **约定性叙述**：信封、认证、分页、并发与幂等、限流、错误码表 |
| [api/ 逐接口详解](../docs/api/README.md) | 每个端点的请求/响应数据结构（`A01`–`A11`） |

**前端文档**（本目录的 `docs/`）：

| 文档 | 内容 |
| --- | --- |
| [F01-前端架构设计](./docs/F01-前端架构设计.md) | 技术选型、目录结构、状态分层、与契约的对接约定、**必须规避的坑** |
| [F02-数据对象模型](./docs/F02-数据对象模型.md) | TypeScript 类型、请求体类型、端点映射、派生字段总表 |
| [F03-运行与联调](./docs/F03-运行与联调.md) | 环境要求、`VITE_*`、代理、脚本命令、联调顺序、同源部署 |
| [F04-设计偏离与差异登记](./docs/F04-设计偏离与差异登记.md) | 与 F01–F03 的偏离（`D` 编号）、模板改造清单、契约观察（`C` 编号） |
| [F05-进度与验证记录](./docs/F05-进度与验证记录.md) | 阶段状态、验证环境、可复现步骤与实测证据、接续指南 |

> **改接口的顺序**：先改 `../docs/S02` → 再改 `../docs/api/` → 最后改代码；
> 前端实现侧的取舍登记到 F04，不要把单端的推进过程写进共用文档。

## 快速开始

> **前置**：Node.js ≥ 22.22（推荐 24.x；实测 24.21）、pnpm（实测 11.x）；后端已在 `127.0.0.1:8000` 运行
> （起法见 [../backend/README.md](../backend/README.md) 或 [F03 §9](./docs/F03-运行与联调.md)）。
> 所有命令都在 **`frontend/`** 目录下执行。

```powershell
pnpm install          # 安装依赖（首次需要能访问 npm registry；运行时不依赖外网）
pnpm dev              # 开发服务器 http://localhost:5173，带 /api 与 /healthz 代理
```

登录用后端的引导管理员（测试配置内置：`bootstrap_admin`，口令见 [F03 §9](./docs/F03-运行与联调.md)）。

### 浏览器级冒烟（可选）

用一个带远程调试端口的 Chrome 驱动真实浏览器走一遍"登录 → 概览"并截图：

```powershell
chrome --headless=new --remote-debugging-port=9333 --user-data-dir=$env:TEMP\pb-chrome about:blank
node scripts/browser-smoke.mjs 9333 http://127.0.0.1:5173/login bootstrap_admin <口令> .verify/dashboard/dashboard.png
```

产物落在 `.verify/<域>/`（已 gitignore，按页面域分目录）；脚本本身随仓库走。详见 [F03 §9.2](./docs/F03-运行与联调.md)。

## 脚本命令

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 启动 Vite 开发服务器（`5173`），带 `/api` 代理 |
| `pnpm build` | `tsc -b && vite build`，类型检查 + 生产构建到 `dist/` |
| `pnpm preview` | 本地预览 `dist/`（**不带代理**，联调请用 `dev`） |
| `pnpm typecheck` | `tsc --noEmit`，提交前使用 |

**骨架期明确不引入**：ESLint / Prettier、单元测试与 E2E、提交钩子——等代码成规模后一次性接入（理由见 F01 §2.1、F03 §6）。

## 目录结构

```text
frontend/                        # 本目录：命令都在这里执行
├── index.html                   # 入口 HTML（标题取 VITE_APP_TITLE；不含任何外网字体链接）
├── vite.config.ts               # 插件、@ 别名、/api 与 /healthz 代理
├── tsconfig.json                # 严格模式 + verbatimModuleSyntax + @/* 别名
├── .env.development / .env.production
├── scripts/browser-smoke.mjs    # 浏览器级冒烟（CDP 驱动，走登录 → 概览并截图）
├── docs/                        # 前端文档（F01 架构 → F05 进度）
└── src/
    ├── main.tsx  App.tsx        # 入口：字体 + 全局样式；主题 → 通知 → 对话框 → 路由
    ├── theme/                   # AppTheme.tsx：MUI 默认 Material Design 2 + 亮/暗 + 字号
    ├── api/                     # client.ts（唯一 fetch 出口）+ 按 A01–A11 分域的接口文件
    ├── types/                   # 领域类型与请求体（只放类型，不 import 运行时代码）
    ├── stores/                  # 窄状态：auth（当前用户）、ui（当前工作组）
    ├── router/                  # 路由表（按路由懒加载）+ RequireAuth / RequireAdmin
    ├── layouts/                 # Dashboard 布局（Header / 三级可收缩 Sidebar）+ Blank 顶栏布局
    ├── views/                   # 一个 view = 一条路由（概览/项目/计划/视图/提醒/审计/管理均已接通）
    ├── components/common/       # PageContainer / StatusTag / CellText / ProgressCell / DataTooltip / filterLayout / TruncatedText / 品牌区 / 加载态
    ├── components/project/      # 项目表单、成员面板、展示元数据
    ├── components/task/         # 任务表单、任务抽屉、任务成员面板、展示元数据
    ├── components/plan/         # 计划视图：行模型 / 筛选栏 / 汇总卡片 / 表格
    ├── components/gantt/        # 视图：时间轴、互斥手柄、草稿及确认面板（F01 §5.11）
    ├── components/reminder/     # 提醒：状态元数据、详情抽屉
    ├── components/audit/        # 审计：动作/对象类型元数据、详情抽屉
    ├── components/attachment/   # 附件：项目/任务共用的列表 + 上传 / 下载 / 两步删除面板
    ├── components/user/         # 用户：创建/编辑/重置密码表单与展示元数据
    ├── components/group/        # 工作组：表单、详情抽屉、成员、加入申请与创建申请审核
    ├── hooks/                   # 模板 Hook（useDialogs / useNotifications）+ 本项目自研 Hook
    ├── utils/                   # datetime（原样透传）/ pagination（0/1 基换算）/ storage / uuid
    └── styles/index.css
```

## 关键设计取舍

以下几条是**有意为之**，详细理由与登记编号见 [F04](./docs/F04-设计偏离与差异登记.md)：

1. **样式统一为 MUI 默认的 Material Design 2**：不用官方模板那套定制主题（Inter 字体、8px 圆角、自定义阴影与 10 组组件覆盖），`src/theme/` 只有一个 `AppTheme.tsx`，在 MD2 默认值之上只做两件事——打开亮/暗颜色方案、把正文与控件字号上调一档（body1 18px）。页面里**不要**各自调字号或主题色。
2. **`api/client.ts` 是唯一直接使用 `fetch` 的地方**：Cookie、信封解包、错误封装、限流头、上传下载全部收口；各域文件只拼路径与类型，**不加工字段**（`updated_at` 必须原样字符串返回）。
3. **业务数据不进 store**：项目/任务是"按 id、按筛选条件"取的数据，进全局 store 会立刻出现缓存新鲜度问题，让 `expected_updated_at` 提交必然 409。视图层用 Hook 加载、局部保存。
4. **版本协议集中在一个 Hook 里**：`useVersionedForm` 负责缓存 `updated_at`、注入 `expected_updated_at`、并在 `409 version_conflict` 时弹窗让用户选"放弃并刷新 / 保留并重试"，**不自动重试、不静默合并**。
5. **错误映射集中**：只有 `useApiError` 做"状态码 → 文案/动作"的映射（401 跳登录、403 提示权限不足、404 统一为"不存在或不可见"……）。
6. **筛选不走 DataGrid 的 `filterModel`**：后端没有对应的表达式协议，筛选由页面自己维护；排序才走白名单表达式。
7. **字体自托管且只引 latin / latin-ext 子集**：运行时零外网请求；不分子集会多打进 50 个字体文件。
8. **视图 / 甘特图**：`/gantt` 项目/成员视图、日/周/月、折叠与详情；默认锁定，warning Switch 开启后支持条外改日期、条内分界改进度和主体平移，短条/粗指针用面板，逐笔确认后保存并等待权威刷新。项目名称停输 500ms、失焦或回车自动服务端匹配，无查询/重置按钮；规则见 F01 §5.11、F04 D45，复现见 F03 §9.6。
9. **模板副本只作留档**：`src/` 是权威代码；`.templates/`（**已入库**，见其中的 `README.md`）仅用于按官方 tag 逐文件 diff 升级，换机器时不必再去官方仓库取。
10. **表格单元格里的内容有硬约束**：文本用 `CellText`（行内 `<span>`，否则会被顶到单元格顶部）、
    "进度条 + 文字"用 `ProgressCell`（块级容器要自己撑满单元格）、悬浮提示用 `DataTooltip`/`textCell`
    （**写了 `renderCell` 才会去掉 DataGrid 自动加的原生 `title`**）。三条都来自实测踩坑，见 F01 §6 第 22、28、34、35 条。
11. **筛选区版式收在 `components/common/filterLayout.ts`**：行容器用 `Box` + `flex/gap`（不要用 `Stack` 的 `spacing`，
    折行后左边缘会错位）；需要"每行铺满"的那一层用 `filterItemSx(min, max)` 的可变宽度。
    项目列表、计划视图、提醒列表、审计共用同一份实现（F01 §5.10 第 8、9 条）。
12. **计划视图是第二类页面**（只读、不分页、按项目分组）：照 `F01 §5.10` 的 9 条抄，
    不要套列表页那套分页/排序状态机；概览页也复用同一份数据（`usePlanView` + `PlanSummaryTiles`），
    因此概览与计划视图永远不会互相矛盾。
13. **开发代理目标不硬编码**：`vite.config.ts` 从 `API_PROXY_TARGET` 读取（默认 `http://127.0.0.1:8000`），
    本机端口被占用时在 `.env.development.local` 覆盖即可。它**刻意不加 `VITE_` 前缀**，
    避免内部地址被暴露给浏览器或进入构建产物（F03 §3/§4）。
14. **附件面板不引入第二张 DataGrid**：项目详情与任务抽屉共用 `components/attachment/AttachmentPanel.tsx`，
    沿用成员面板的"列表 + 动作"结构，轻量分页 10 条/页；逻辑删除与彻底删除保持**两步**，
    上传 / 下载 / 删除按钮按 `canWriteProjectContent` / `canEdit` 提前禁用（A07、F05 §5.16）。
15. **管理域拆成"两个列表 + 一个详情抽屉 + 三个表单"**：用户/工作组列表复用 §5.9；工作组详情用
    `?groupId=` 抽屉内的成员/加入申请标签页；用户编辑与组编辑复用 `useVersionedForm`，成员软移除/恢复
    与加入申请审核都是独立动作。组更新响应不带调用者成员投影，保存后必须重新 GET（F01 §6 第 37 条、F04 C5）。

## 已知项

- 首屏（登录页）实测传输约 **249 kB（gzip）**；项目列表/详情页各约 **444 kB**——表格与日期组件随路由按需加载。原始 JS 约 1.7 MB，**部署时必须开 gzip/brotli**（F04 D23/D25、F03 §8）；
- 顶栏的颜色模式是"图标切换亮/暗"，**没有回到"跟随系统"的入口**（初始默认仍是 System）；
- 中文由系统字体栈回退渲染（Roboto 不含中文字形），中文字体观感取决于客户端系统；
- 表格横向会有少量溢出：项目列表约 15px、提醒列表约 23px（`scrollWidth - clientWidth`），截图里看不到滚动条轨道，属 DataGrid flex 列 + 滚动条的既有行为；
- 单元格悬浮提示的"白底黑字"是**有意固定**的（贴近原生 title 观感），因此在**暗色模式下会有一块亮色浮层**；要跟随主题只改 `DataTooltip` 里的 `dataTooltipSlotProps` 一处（F04 D33）；
- 计划视图**不提供排序**；**提醒页**的“状态”筛选只作用于**当前页**（`GET /reminders` 没有 `status` 参数），界面上已明示范围（F01 §5.10、F04 D31）；
- 筛选下拉的空值默认项（“全部/不限/全部类型”等）统一通过 `slotProps.select.displayEmpty` + `inputLabel.shrink` 显示，不要只写一个 `<MenuItem value="">`（F01 §6 第 40 条）；
- 本机 8000 若落在 Windows 保留端口区间，开发代理可用 `API_PROXY_TARGET` 覆盖（默认仍是 8000，F03 §4）；**不要改 `vite.config.ts` 的默认值**；
- 审计 `changes` 的自由文本字段可能显示 `<由请求提供>`（服务端不把描述类正文写进记录），详情抽屉里已解释，见 F04 C4；
- 附件面板默认每页 10 条；逻辑删除只改可见性、**不释放配额**，要释放必须再执行"彻底删除"；文件大小上限与扩展名白名单以服务端 `storage.*` 配置为准（A07、F05 §5.16）；
- 用户管理只提供 `include_disabled` / 分页 / 排序（A02 没有文本筛选）；工作组成员与加入申请面板一次加载前 100 条，超过时界面会提示（F05 §7.3 第 18 条）；
- 审计的时间筛选用与计划页同风格的 `DateTimePicker`，保留到分钟的精度（A09 仍接收 RFC3339）；
- P03 甘特图日期/进度编辑已合并，附件 404 口径已修复；更多任务状态/日期范围筛选仍为可选增强，当前范围见文档总览，历史记录见 F05。

完整清单与处理时机见 [F05 §7.3](./docs/F05-进度与验证记录.md)。

## 许可

内部项目，未声明开源许可。

密码重置完整浏览器验收：`node scripts/password-reset-smoke.mjs`（前置与参数见脚本头部、F03/F05）。

## 附件统一预览（2026-10-23）

项目/任务文件名打开同一悬浮面板，支持 PDF、位图、文本、DOCX 文字、XLSX 工作表；工具栏可下载或在新标签页打开。只由关闭按钮退出，空白/Escape 保留。PDF.js、Mammoth、read-excel-file 按需加载并本地解析，无外部预览服务；限制与构建资源见 [F01](docs/F01-前端架构设计.md) / [F03](docs/F03-运行与联调.md) 文末，浏览器复验脚本为 `scripts/attachment-preview-smoke.mjs`。

## 上级任务与我的附件（2026-10-23）

任务抽屉支持点击上级任务名称，在同一抽屉切换详情。工作台新增“附件管理”，集中查询本人上传且当前可访问的附件，支持搜索/项目及类型筛选、分页排序、预览下载和两步删除；归档只读及原有权限继续生效。新增查询接口见 [A07 §8](../docs/api/A07-attachments.md)，前端验收见 [F05](docs/F05-进度与验证记录.md) 文末。

工作组申请和审核接口见 A03 §14–§18。部署当前前端时，配套后端须完成迁移 18，统一登录与本人绑定按服务端配置显示，项目生命周期运行边界见 B03 §8.7。

P04当前交付：首页与项目详情图形/动态、数据概览与周期报告、四屏会议演示、MUI日期统一及4页横向打印。接口见[A11](../docs/api/A11-insights.md)，客户端现行设计见F01/F02，运行与演示见F03；P04已归档。


P05（2026-11-06）已完成 main 合并、全局设计同步与归档；类型检查/构建、四账号桌面与手机 68 项断言、P04 53 项回归通过，详见 F03/F05。
