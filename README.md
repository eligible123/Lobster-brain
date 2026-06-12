# Windows Task Closed Loop Demo

本项目用于验证一个完整闭环：用户在手机 H5 输入一句自然语言，后端解析并创建任务，本地 Windows 执行端自动完成操作，手机实时查看执行状态和结果，后台查看任务记录、执行链路和运营数据。

Demo 已在本机跑通以下场景：

- `帮我搜索最近热门电影`：后端创建 `SEARCH_MOVIE` 任务，Windows Agent 打开 B 站热门电影搜索结果页。
- `加入腾讯会议1234`：后端创建 `JOIN_MEETING` 任务，Windows Agent 唤起本机腾讯会议，输入会议号并点击加入。
- `创建一个腾讯会议`：后端创建 `CREATE_MEETING` 任务，Windows Agent 唤起腾讯会议并点击快速会议。

## 项目目录结构

```text
D:\lb
├─ frontend/
│  └─ index.html              # 移动端 H5：任务输入、任务状态、实时日志
├─ backend/
│  ├─ server.js               # API、Intent Router、状态机、WebSocket、调度、静态资源服务
│  └─ db/
│     └─ schema.sql           # MySQL 生产表结构设计
├─ windows-agent/
│  └─ agent.py                # Windows 执行端：轮询任务、执行动作、回传状态和日志
├─ admin/
│  ├─ index.html              # 后台管理：任务列表、详情链路、运营看板、Agent 状态
│  └─ echarts-lite.js         # Demo 图表适配器，可替换为正式 ECharts
├─ docs/
│  ├─ architecture.mmd        # Mermaid 架构图
│  ├─ engineering-plan.md     # 完整工程方案
│  └─ recording-script.md     # Demo 录屏脚本
└─ runtime/
   ├─ db.json                 # Demo 本地持久化数据，模拟 task/task_log/agent_node
   ├─ agent.log               # Agent 运行日志
   └─ server.log              # 后端运行日志
```

## 快速启动

启动后端：

```powershell
cd D:\lb
node .\backend\server.js
```

启动 Windows Agent：

```powershell
cd D:\lb
python .\windows-agent\agent.py
```

访问页面：

- 移动端 H5：http://localhost:18080/mobile
- 后台管理：http://localhost:18080/admin
- 健康检查：http://localhost:18080/health

如需强制指定腾讯会议路径：

```powershell
$env:TENCENT_MEETING_EXE='D:\Tencent\WeMeet\wemeetapp.exe'
python .\windows-agent\agent.py
```

如需录屏演示但没有真实腾讯会议环境：

```powershell
$env:TENCENT_DEMO_MODE='1'
python .\windows-agent\agent.py
```

## 前端、后端、Agent、后台数据的协作关系

系统由四层组成：移动端 H5、后端任务服务、Windows Agent、后台管理系统。

### 移动端 H5

移动端 H5 是用户入口，负责：

- 输入自然语言任务，例如 `帮我搜索最近热门电影`、`加入腾讯会议1234`、`创建一个腾讯会议`。
- 调用 `POST /task/create` 创建任务。
- 通过 `WebSocket /ws?taskId=xxx` 订阅当前任务状态。
- 展示任务 ID、状态、当前步骤、开始时间、结束时间、执行结果和执行链路。

移动端不直接执行任何 Windows 操作，只负责提交任务和实时展示状态。

### 后端任务服务

后端是闭环中枢，负责：

- 接收 H5 的自然语言任务。
- 通过 Intent Router 识别任务类型。
- 创建任务并写入本地 `runtime/db.json`，生产环境可替换为 MySQL。
- 管理任务状态机：`CREATED -> QUEUED -> RUNNING -> SUCCESS/FAILED/AGENT_OFFLINE`。
- 提供 Agent 拉取接口 `GET /task/pull`。
- 接收 Agent 回传接口 `POST /task/report`。
- 将每个关键事件写入 `task_log`。
- 通过 WebSocket 推送任务状态、Agent 状态和统计数据。

### Windows 执行端 Agent

Windows Agent 是本地执行器，负责：

- 每 2 秒调用 `GET /task/pull` 拉取待执行任务。
- 执行 `SEARCH_MOVIE`、`JOIN_MEETING`、`CREATE_MEETING` 三类任务。
- 搜索电影时调用 `webbrowser.open()` 打开搜索结果页。
- 腾讯会议任务会检测运行中的 `wemeetapp.exe`、唤起窗口、点击按钮、输入会议号或点击快速会议。
- 每个执行步骤都通过 `POST /task/report` 回传后端。
- 异常转成标准错误码，例如 `APP_NOT_FOUND`、`ELEMENT_NOT_FOUND`、`BROWSER_OPEN_FAILED`。

Agent 不直接写数据库，只通过后端 API 汇报状态，保证数据流集中、可追踪。

### 后台管理系统

后台用于运营和排障，负责：

- 任务列表：任务 ID、任务内容、任务类型、状态、创建时间、耗时、执行机器。
- 任务详情：完整执行链路，例如创建任务、意图识别、进入队列、派发 Agent、打开浏览器、输入会议号、成功或失败。
- 运营看板：总任务数、成功率、失败率、平均耗时、今日任务数、任务类型分布、Agent 在线状态。
- 通过 WebSocket 实时刷新后台数据。

后台读取的是同一份任务和日志数据，因此手机端状态、后台列表、后台详情、运营统计是一致的。

## 真实闭环链路

一次任务从输入到完成的链路如下：

```text
用户手机 H5 输入任务
  -> POST /task/create
  -> 后端 Intent Router 识别任务类型
  -> 创建 task，写 task_log: TASK_CREATED / INTENT_ROUTED
  -> 状态进入 QUEUED
  -> Agent 每 2 秒 GET /task/pull
  -> 后端派发任务，状态进入 RUNNING，写 TASK_DISPATCHED
  -> Agent 执行本地 Windows 操作
  -> Agent 多次 POST /task/report 回传步骤
  -> 后端写 task_log，WebSocket 推送 H5 和后台
  -> 任务进入 SUCCESS 或 FAILED
  -> 手机显示结果，后台展示记录、链路和统计
```

以 `加入腾讯会议1234` 为例，成功链路为：

```text
TASK_CREATED：收到自然语言任务
INTENT_ROUTED：识别为 JOIN_MEETING，提取 meetingId=1234
TASK_QUEUED：进入待执行队列
TASK_DISPATCHED：派发给 windows-agent-xxx
START_TENCENT_MEETING：检测运行中的 wemeetapp 并唤起主窗口
FIND_JOIN_BUTTON：腾讯会议已就绪
UIA_FALLBACK：uiautomation 不可用时切换键鼠兜底
TASK_SUCCESS：已输入会议号并点击加入会议
```

以 `帮我搜索最近热门电影` 为例，成功结果为：

```json
{
  "status": "success",
  "message": "已打开热门电影搜索结果",
  "url": "https://search.bilibili.com/all?keyword=%E7%83%AD%E9%97%A8%E7%94%B5%E5%BD%B1"
}
```

## 任务状态如何流转

状态机如下：

```text
CREATED -> QUEUED -> RUNNING -> SUCCESS
                         ├── FAILED
                         └── AGENT_OFFLINE
```

状态含义：

- `CREATED`：后端收到任务创建请求。
- `QUEUED`：意图识别成功，任务进入待执行队列。
- `RUNNING`：任务已被 Agent 拉取并开始执行。
- `SUCCESS`：Agent 执行成功，后端记录结果。
- `FAILED`：执行失败，后端记录错误码和失败详情。
- `AGENT_OFFLINE`：任务执行期间 Agent 超过心跳阈值未在线。

状态流转时间会被记录：

- `createTime`：任务创建时间。
- `queuedTime`：进入队列时间。
- `startTime`：开始执行时间。
- `finishTime`：成功、失败或离线终态时间。
- `updateTime`：最后更新时间。

后台列表中的“耗时”来自：

```text
finishTime - createTime
```

## 失败如何记录和定位

失败不会只显示“失败”，而是会写入结构化错误码和完整 `task_log`。

### Agent 离线

检测方式：后端定时检查 Agent 心跳，超过 `AGENT_OFFLINE_MS` 判定离线。

记录方式：

```json
{
  "status": "AGENT_OFFLINE",
  "errorCode": "AGENT_OFFLINE",
  "event": "AGENT_OFFLINE",
  "detail": "Agent 超过心跳阈值未上报"
}
```

后台展示：执行节点离线，并在任务详情里看到离线时间和 Agent ID。

### 腾讯会议未启动或未安装

检测方式：Agent 查找运行中的 `wemeetapp.exe`、配置路径、常见安装路径和 `wemeet://` 协议。

记录方式：

```json
{
  "status": "FAILED",
  "errorCode": "APP_NOT_FOUND",
  "event": "APP_NOT_FOUND",
  "detail": "未找到腾讯会议客户端、运行进程或 wemeet:// 协议"
}
```

### UI 元素定位失败

检测方式：无法找到腾讯会议主窗口、加入会议按钮、会议号输入框、快速会议按钮，或键鼠兜底失败。

记录方式：

```json
{
  "status": "FAILED",
  "errorCode": "ELEMENT_NOT_FOUND",
  "event": "ELEMENT_NOT_FOUND",
  "detail": "未找到加入会议窗口"
}
```

### 任务超时

检测方式：后端扫描 `RUNNING` 任务，如果运行超过 `TASK_TIMEOUT_MS`，自动失败。

记录方式：

```json
{
  "status": "FAILED",
  "errorCode": "TASK_TIMEOUT",
  "event": "TASK_TIMEOUT",
  "detail": "任务运行超过超时阈值"
}
```

### 浏览器打开失败

记录方式：

```json
{
  "status": "FAILED",
  "errorCode": "BROWSER_OPEN_FAILED",
  "event": "BROWSER_OPEN_FAILED",
  "detail": "webbrowser.open 返回 False"
}
```

每条 `task_log` 至少包含：任务 ID、事件、详情、状态、错误码、Agent ID、执行机器、创建时间。后台任务详情按时间线展示这些日志，所以可以定位失败发生在哪一步。

## 数据如何追踪

Demo 数据保存在 `runtime/db.json`，结构模拟生产数据库：

- `tasks`：任务主表。
- `logs`：任务日志表。
- `agents`：Agent 节点表。
- `counters`：Demo ID 计数器。

生产环境建议使用 MySQL，表结构见 `backend/db/schema.sql`。

核心表：

### task

保存任务当前状态和结果：

- `task_no`：任务业务 ID。
- `content`：用户输入原文。
- `task_type`：任务类型。
- `status`：当前状态。
- `current_step`：当前步骤。
- `params`：结构化参数。
- `result`：执行结果。
- `error_code`：错误码。
- `agent_id`、`machine_name`：执行节点。
- `create_time`、`queued_time`、`start_time`、`finish_time`、`update_time`：状态时间。

### task_log

保存完整执行链路：

- `TASK_CREATED`
- `INTENT_ROUTED`
- `TASK_QUEUED`
- `TASK_DISPATCHED`
- `OPEN_BROWSER_SEARCH`
- `START_TENCENT_MEETING`
- `FIND_JOIN_BUTTON`
- `CLICK_QUICK_MEETING`
- `UIA_FALLBACK`
- `TASK_SUCCESS`
- `APP_NOT_FOUND`
- `ELEMENT_NOT_FOUND`
- `TASK_TIMEOUT`
- `AGENT_OFFLINE`

### agent_node

保存执行节点状态：

- `agent_id`
- `machine_name`
- `status`
- `capabilities`
- `first_seen`
- `last_heartbeat`
- `offline_time`

## API 设计

### 创建任务

```http
POST /task/create
Content-Type: application/json
```

请求：

```json
{
  "text": "加入腾讯会议1234"
}
```

响应：

```json
{
  "taskId": "Txxx",
  "task": {
    "taskId": "Txxx",
    "taskType": "JOIN_MEETING",
    "status": "QUEUED",
    "currentStep": "等待 Windows Agent 拉取"
  }
}
```

### Agent 拉取任务

```http
GET /task/pull?agentId=windows-agent-001&machineName=DESKTOP-001
```

响应：

```json
{
  "task": {
    "taskId": "Txxx",
    "taskType": "JOIN_MEETING",
    "params": {
      "meetingId": "1234"
    },
    "status": "RUNNING"
  }
}
```

### Agent 回传状态

```http
POST /task/report
Content-Type: application/json
```

请求：

```json
{
  "taskId": "Txxx",
  "status": "RUNNING",
  "currentStep": "输入会议号",
  "detail": "已输入会议号 1234",
  "event": "INPUT_MEETING_ID",
  "agentId": "windows-agent-001",
  "machineName": "DESKTOP-001"
}
```

### 查询接口

- `GET /task/list`：任务列表。
- `GET /task/{taskId}`：任务详情和日志。
- `GET /task/stats`：运营统计。
- `GET /agent/list`：Agent 列表。
- `GET /health`：健康检查。

## WebSocket 设计

连接地址：

```text
ws://localhost:18080/ws
ws://localhost:18080/ws?taskId=Txxx
```

任务更新消息：

```json
{
  "type": "task.update",
  "taskId": "Txxx",
  "task": {
    "status": "RUNNING",
    "currentStep": "打开浏览器搜索页"
  },
  "log": {
    "event": "OPEN_BROWSER_SEARCH",
    "detail": "准备打开搜索结果页"
  }
}
```

消息类型：

- `hello`：WebSocket 建立。
- `task.update`：任务状态、步骤、结果或错误更新。
- `stats.update`：运营统计更新。
- `agent.update`：Agent 在线或离线状态更新。

## 架构图

```mermaid
flowchart LR
  Mobile[Mobile H5] -->|POST /task/create| Gateway[API Gateway / Node Server]
  Admin[Admin Console] -->|GET /task/list /task/stats| Gateway
  Gateway --> Router[Intent Router]
  Router --> TaskService[Task Service]
  TaskService --> StateMachine[Task State Machine]
  TaskService --> MySQL[(MySQL task / task_log)]
  TaskService --> JsonStore[(Demo JSON Store)]
  TaskService -->|WebSocket /ws task.update| Mobile
  TaskService -->|WebSocket /ws stats.update| Admin
  AgentService[Agent Service / Pull API] --> TaskService
  WindowsAgent[Windows Agent] -->|GET /task/pull every 2s| AgentService
  WindowsAgent -->|POST /task/report logs/status| TaskService
  TaskService -->|AGENT_OFFLINE detection| Admin
  WindowsAgent --> Browser[Browser]
  WindowsAgent --> Tencent[Tencent Meeting]

  subgraph StatusFlow[Task status flow]
    CREATED --> QUEUED --> RUNNING --> SUCCESS
    RUNNING --> FAILED
    RUNNING --> AGENT_OFFLINE
  end

  StateMachine -.writes.-> StatusFlow
  WindowsAgent -.execution logs.-> MySQL
```

## 闭环是否真实跑通

当前 Demo 不是静态页面模拟，而是真实执行：

- 后端真实监听 `18080` 端口。
- H5 真实调用 `POST /task/create`。
- Agent 真实轮询 `GET /task/pull`。
- 搜索电影真实打开浏览器搜索页。
- 腾讯会议真实唤起本机 `wemeetapp.exe` 窗口，并执行点击和输入动作。
- 每个步骤真实写入 `runtime/db.json`。
- H5 和后台通过 WebSocket 实时刷新。

验证过的任务结果包括：

- `SEARCH_MOVIE`：`SUCCESS`，打开 B 站热门电影搜索页。
- `JOIN_MEETING`：`SUCCESS`，检测到运行中的腾讯会议并输入会议号。
- `CREATE_MEETING`：`SUCCESS`，检测到运行中的腾讯会议并点击快速会议。

## 执行稳定性设计

当前 Demo 的稳定性措施：

- Agent 每 2 秒轮询，后端不可用时退避重试。
- Agent 每次拉取任务时都会上报心跳。
- 后端检测 Agent 离线并更新任务状态。
- 腾讯会议支持多层检测：运行中进程、配置路径、常见路径、协议启动。
- 腾讯会议自动化支持多层兜底：`uiautomation` 优先，失败后使用 `pyautogui + pyperclip`。
- 任务超时由后端统一处理。
- 所有失败都写入标准错误码和 `task_log`。
- 后台可以按任务查看完整执行链路。

后续生产增强：

- Agent 作为 Windows Service 运行。
- 加 watchdog 自动拉起 Agent。
- 每个 UI 自动化步骤失败时截图并上传。
- 保存控件树、窗口标题、进程列表、最近 100 行 Agent 日志。
- 对外部 App 版本变化建立选择器版本库。
- 支持任务重试、取消、人工接管。

## 未来如何扩展到云 Windows

目标是从单机 Windows Agent 扩展为云 Windows 资源池。

支持资源：

- AWS WorkSpaces
- 阿里云云桌面
- Azure Virtual Desktop

扩展设计：

1. 增加 `agent_node` 资源池表，记录区域、规格、租户、能力标签、健康状态、当前负载。
2. Task Service 根据任务类型、用户组织、地域、能力标签和负载选择 Agent。
3. Agent 拉取任务时带上能力信息，例如 `browser`、`tencent_meeting`、`office`、`wechat`。
4. 引入任务租约机制：派发任务后生成 lease，Agent 定期续约，超时自动回收。
5. 云桌面使用标准镜像，预装浏览器、腾讯会议、Agent、RPA 依赖和日志采集器。
6. 根据队列长度、平均等待时间、失败率和资源使用率自动扩缩容。
7. 连续失败的 Agent 自动隔离，后台告警并停止派发新任务。

任务路由策略：

```text
taskType + orgId + region + requiredCapability + queueWait + agentHealth + currentLoad -> agentId
```

扩缩容策略：

- 队列等待超过 30 秒且可用 Agent 不足时扩容。
- 云桌面空闲超过 15 分钟时缩容。
- 失败率超过阈值时隔离节点。
- 重要客户可绑定专属资源池。

## 未来如何扩展多用户

新增核心模型：

- `user`：用户账号、手机号、邮箱、状态。
- `organization`：组织、套餐、计费主体。
- `role`：管理员、运营、普通用户、审计员。
- `permission`：任务创建、任务查看、Agent 管理、运营看板查看。
- `quota`：每日任务数、并发任务数、云桌面时长、LLM 调用次数。
- `audit_log`：用户操作审计。

多用户改造点：

1. `task` 表增加 `user_id`、`org_id`、`source_device`。
2. 所有查询按 `org_id` 做数据隔离。
3. API Gateway 增加 JWT 鉴权。
4. 后台按角色展示不同菜单和数据范围。
5. 创建任务前检查配额，并发数超限则拒绝或排队。
6. Agent 可绑定组织、资源池或地域。
7. 操作审计记录用户、IP、设备、请求参数和结果。

权限示例：

```text
普通用户：创建任务、查看自己的任务
组织管理员：查看组织任务、管理成员、查看配额
运营人员：查看全局看板、处理失败任务
审计员：只读任务和操作日志
```

## 未来如何扩展大模型能力

当前 Intent Router 是规则识别，适合 Demo 的三个场景。未来可以接入大模型，把自然语言变成可执行计划。

可接入模型：

- OpenAI GPT
- Claude
- DeepSeek
- Qwen

目标：

```text
自然语言 -> 意图识别 -> 参数抽取 -> 多步骤任务计划 -> Agent 执行
```

示例输入：

```text
明天下午帮我开腾讯会议并邀请团队
```

LLM 输出计划：

```json
{
  "taskType": "COMPOSITE_PLAN",
  "steps": [
    { "type": "CREATE_MEETING", "time": "tomorrow afternoon" },
    { "type": "SEND_INVITATION", "targets": "team" },
    { "type": "CREATE_REMINDER", "offsetMinutes": 15 }
  ]
}
```

工程要求：

- LLM 输出必须通过 JSON Schema 校验。
- 高风险动作需要用户二次确认。
- 复杂任务拆成父子任务，分别记录状态和日志。
- LLM Prompt、模型版本、输出计划、用户确认记录都要写入审计日志。
- 规则 Intent Router 保留为兜底，避免大模型不可用时系统不可用。
- 对 Agent 能力做匹配，模型不能生成当前 Agent 不支持的动作。

## 未来如何扩展语音能力

语音链路：

```text
语音输入 -> ASR -> 文本任务 -> Intent Router / LLM Planner -> Agent 执行 -> TTS 结果播报
```

扩展方案：

1. 移动端使用 Web Audio API 采集语音。
2. ASR 将语音转文本，可选 Whisper、浏览器 SpeechRecognition、讯飞、阿里云或腾讯云。
3. 文本进入现有 `POST /task/create`，复用任务状态机和日志链路。
4. 对含糊指令进行追问，例如“帮我开会”需要确认时间、参会人、是否立即开始。
5. Agent 执行完成后，后端生成播报文本。
6. TTS 将结果播报给用户，例如“会议已创建，会议号是 xxxx”。
7. 保存语音任务的音频 ID、转写文本、ASR 置信度、用户确认记录和执行结果。

语音不会另起一套任务系统，而是复用当前任务创建、状态流转、Agent 执行、日志追踪和 WebSocket 推送能力。

## 关键接口清单

- `POST /task/create`：创建任务。
- `GET /task/pull`：Agent 拉取待执行任务。
- `POST /task/report`：Agent 回传状态、结果、错误码和日志。
- `GET /task/list`：后台任务列表。
- `GET /task/{taskId}`：任务详情和完整日志。
- `GET /task/stats`：运营看板统计。
- `GET /agent/list`：Agent 节点列表。
- `WS /ws`：实时推送任务状态、Agent 状态和统计。

## 错误码清单

- `AGENT_OFFLINE`：执行节点离线。
- `APP_NOT_FOUND`：腾讯会议未安装、未运行且无法启动。
- `ELEMENT_NOT_FOUND`：UI 元素定位失败。
- `TASK_TIMEOUT`：任务执行超时。
- `BROWSER_OPEN_FAILED`：浏览器打开失败。
- `UNSUPPORTED_INTENT`：自然语言无法路由到支持场景。
- `UNSUPPORTED_TASK_TYPE`：Agent 不支持该任务类型。

## 录屏建议

录屏脚本见 `docs/recording-script.md`。建议展示顺序：

1. 打开移动端 H5。
2. 输入 `帮我搜索最近热门电影`。
3. 展示浏览器打开搜索结果页。
4. 手机端状态变为成功。
5. 后台任务列表出现记录。
6. 后台任务详情展示完整链路。
7. 输入 `加入腾讯会议1234`。
8. 展示腾讯会议被唤起、会议号输入、点击加入。
9. 后台查看任务链路和 Agent 节点。
10. 打开运营看板，展示总任务数、成功率、失败率、平均耗时、今日任务数。

## 详细工程文档

更多细节见：

- `docs/engineering-plan.md`
- `docs/architecture.mmd`
- `docs/recording-script.md`
- `backend/db/schema.sql`
