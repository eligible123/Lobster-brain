# Windows 本地执行闭环 Demo 工程方案

## 1. 项目目录结构

```text
D:\lb
├─ frontend/
│  └─ index.html              # 移动端 H5，任务输入与状态页
├─ backend/
│  ├─ server.js               # API、WebSocket、调度、状态机、静态资源服务
│  └─ db/
│     └─ schema.sql           # MySQL 生产表结构
├─ windows-agent/
│  └─ agent.py                # Windows 执行端，轮询任务并回传状态
├─ admin/
│  ├─ index.html              # 后台管理系统
│  └─ echarts-lite.js         # Demo 图表适配器，可替换真实 ECharts
├─ docs/
│  ├─ architecture.mmd        # Mermaid 架构图
│  ├─ engineering-plan.md     # 本文档
│  └─ recording-script.md     # Demo 录屏脚本
└─ runtime/
   └─ db.json                 # Demo 本地持久化数据
```

## 2. 完整技术架构说明

本 Demo 使用轻量运行栈保证真实跑通：

- 移动端 H5：原生 HTML/CSS/JavaScript，适配手机浏览器。
- 后端服务：Node.js 原生 `http`，无外部依赖，提供 REST API、WebSocket、静态页面托管、任务调度、状态机和 JSON 持久化。
- Windows Agent：Python 标准库实现轮询、浏览器调用、腾讯会议启动和回传；可选 `uiautomation` 做真实 UI 控制。
- 后台管理：原生 HTML/CSS/JavaScript，展示任务列表、任务详情、执行链路、运营看板和 Agent 状态。
- Demo 数据层：`runtime/db.json`，便于本机运行；生产设计为 MySQL。

核心链路：

1. 用户在手机 H5 输入自然语言。
2. H5 调用 `POST /task/create`。
3. 后端 Intent Router 输出 `SEARCH_MOVIE`、`JOIN_MEETING` 或 `CREATE_MEETING`。
4. 后端创建任务，写入 `task` 和 `task_log`，状态进入 `QUEUED`。
5. Windows Agent 每 2 秒调用 `GET /task/pull` 拉取任务。
6. 后端派发任务，状态进入 `RUNNING`，记录执行机器。
7. Agent 执行动作，并多次调用 `POST /task/report` 回传步骤、状态、结果或错误码。
8. 后端通过 `/ws` 推送任务变化，手机和后台实时刷新。
9. 后台可查看任务列表、完整执行链路、统计指标和 Agent 在线状态。

## 3. 数据库设计

Demo 使用 JSON Store，但生产推荐 MySQL。核心表如下，完整 SQL 在 `backend/db/schema.sql`。

### task

字段：

- `id`：数据库主键。
- `task_no`：业务任务 ID，对应 Demo 中 `taskId`。
- `content`：用户原始自然语言。
- `task_type`：`SEARCH_MOVIE`、`JOIN_MEETING`、`CREATE_MEETING`。
- `status`：任务状态。
- `current_step`：当前执行步骤。
- `params`：结构化参数，例如会议号、搜索 URL。
- `result`：执行结果 JSON 文本。
- `error_code`：故障码。
- `agent_id`、`machine_name`：执行节点。
- `create_time`、`queued_time`、`start_time`、`finish_time`、`update_time`：状态流转时间。

### task_log

每个关键事件写一条日志：

- `TASK_CREATED`：创建任务。
- `INTENT_ROUTED`：意图识别。
- `TASK_QUEUED`：进入队列。
- `TASK_DISPATCHED`：派发 Agent。
- `OPEN_BROWSER`：打开浏览器。
- `START_TENCENT_MEETING`：启动腾讯会议。
- `INPUT_MEETING_ID`：输入会议号。
- `TASK_SUCCESS`：任务成功。
- `APP_NOT_FOUND`、`ELEMENT_NOT_FOUND`、`TASK_TIMEOUT`、`AGENT_OFFLINE`：故障事件。

### agent_node

记录 Agent 注册、能力、心跳和离线时间。生产中用于调度、资源池和离线告警。

### task_status_flow

生产建议独立记录状态流转历史，便于审计和 SLA 分析。Demo 中状态变化已写入 `task_log`。

## 4. API 设计

### POST /task/create

请求：

```json
{
  "text": "加入腾讯会议1234"
}
```

响应：

```json
{
  "taskId": "Tmabc00001",
  "task": {
    "taskId": "Tmabc00001",
    "taskType": "JOIN_MEETING",
    "status": "QUEUED",
    "currentStep": "等待 Windows Agent 拉取"
  }
}
```

处理逻辑：校验文本，调用 Intent Router，创建任务，写日志，进入队列，通过 WebSocket 推送。

### GET /task/pull

Agent 调用：

```text
GET /task/pull?agentId=windows-agent-001&machineName=DESKTOP-001
```

响应：

```json
{
  "task": {
    "taskId": "Tmabc00001",
    "taskType": "JOIN_MEETING",
    "params": { "meetingId": "1234" },
    "status": "RUNNING"
  },
  "agent": {
    "agentId": "windows-agent-001",
    "status": "ONLINE"
  }
}
```

处理逻辑：登记心跳，选取最早 `QUEUED` 任务，绑定 Agent，状态改为 `RUNNING`。

### POST /task/report

请求：

```json
{
  "taskId": "Tmabc00001",
  "status": "RUNNING",
  "currentStep": "输入会议号",
  "detail": "已输入 1234",
  "event": "INPUT_MEETING_ID",
  "agentId": "windows-agent-001",
  "machineName": "DESKTOP-001"
}
```

成功响应：

```json
{
  "ok": true,
  "task": {
    "taskId": "Tmabc00001",
    "status": "RUNNING"
  }
}
```

失败上报示例：

```json
{
  "taskId": "Tmabc00001",
  "status": "FAILED",
  "currentStep": "UI元素定位失败",
  "errorCode": "ELEMENT_NOT_FOUND",
  "detail": "未找到加入会议按钮"
}
```

### 查询接口

- `GET /task/list`：任务列表。
- `GET /task/{taskId}`：任务详情和日志。
- `GET /task/stats`：运营统计。
- `GET /agent/list`：Agent 列表。
- `GET /health`：健康检查。

## 5. WebSocket 设计

连接地址：

```text
ws://localhost:18080/ws
ws://localhost:18080/ws?taskId=Tmabc00001
```

推送消息：

```json
{
  "type": "task.update",
  "taskId": "Tmabc00001",
  "task": {
    "status": "RUNNING",
    "currentStep": "打开浏览器"
  },
  "log": {
    "event": "OPEN_BROWSER",
    "detail": "准备打开 https://www.bilibili.com"
  }
}
```

消息类型：

- `hello`：连接建立。
- `task.update`：任务状态或步骤变化。
- `stats.update`：运营统计变化。
- `agent.update`：Agent 在线状态变化。

移动端使用带 `taskId` 的连接，只接收当前任务事件。后台使用全局连接，任意任务变化都刷新列表和统计。

## 6. Agent 设计

Agent 位于 `windows-agent/agent.py`，职责：

1. 每 2 秒调用 `/task/pull`。
2. 拉取任务后执行对应动作。
3. 每个关键步骤调用 `/task/report`。
4. 所有异常转为标准错误码并写入 `task_log`。

### SEARCH_MOVIE

执行：

```python
webbrowser.open("https://www.bilibili.com", new=2)
```

成功结果：

```json
{
  "status": "success",
  "message": "已打开热门电影页面",
  "url": "https://www.bilibili.com"
}
```

### JOIN_MEETING

执行顺序：

1. 查找腾讯会议可执行文件或 `wemeet://` 协议。
2. 启动腾讯会议。
3. 使用 `uiautomation` 查找主窗口。
4. 点击“加入会议”。
5. 输入会议号。
6. 点击最终加入按钮。
7. 回传成功或错误码。

可配置项：

- `SERVER_URL`：后端地址，默认 `http://127.0.0.1:18080`。
- `POLL_INTERVAL`：轮询间隔，默认 2 秒。
- `TENCENT_MEETING_EXE`：腾讯会议 exe 路径。
- `TENCENT_DEMO_MODE=1`：腾讯会议演示模式，不依赖真实客户端。

### CREATE_MEETING

执行顺序：启动腾讯会议，点击“快速会议”，尝试获取会议号，回传：

```json
{
  "meetingId": "xxxx",
  "status": "success"
}
```

## 7. 状态机设计

状态：

```text
CREATED -> QUEUED -> RUNNING -> SUCCESS
                         ├── FAILED
                         └── AGENT_OFFLINE
```

状态含义：

- `CREATED`：后端已收到请求。
- `QUEUED`：意图识别成功，等待 Agent 拉取。
- `RUNNING`：任务已派发，Agent 正在执行。
- `SUCCESS`：任务执行成功，并写入结果。
- `FAILED`：应用未找到、元素定位失败、浏览器打开失败、超时或未知错误。
- `AGENT_OFFLINE`：已派发任务的 Agent 超过心跳阈值未在线。

状态流转要求：

- 每次流转更新 `update_time`。
- 进入 `QUEUED` 写 `queued_time`。
- 首次进入 `RUNNING` 写 `start_time`。
- 进入终态写 `finish_time`。
- 每次流转写 `task_log`。
- 终态任务不可再次派发。

## 8. 故障处理方案

### Agent 离线

检测：后端定时检查 `agent.lastHeartbeat`，超过 `AGENT_OFFLINE_MS` 判定离线。

处理：

- Agent 状态改为 `OFFLINE`。
- 该 Agent 正在执行的任务改为 `AGENT_OFFLINE`。
- 写入 `task_log`：`event=AGENT_OFFLINE`，`errorCode=AGENT_OFFLINE`。
- 后台展示“执行节点离线”。

### 腾讯会议未启动

检测：Agent 找不到 `TENCENT_MEETING_EXE`、常见安装路径和 `wemeet://` 协议。

处理：

- 任务状态 `FAILED`。
- `errorCode=APP_NOT_FOUND`。
- 日志记录“未找到腾讯会议客户端或 wemeet:// 协议”。

### UI 元素定位失败

检测：`uiautomation` 未安装、窗口不存在、按钮不存在、输入框不存在。

处理：

- 任务状态 `FAILED`。
- `errorCode=ELEMENT_NOT_FOUND`。
- 日志记录具体元素，例如“未找到加入会议按钮”。

### 超时

检测：后端定时扫描 `RUNNING` 任务，运行超过 `TASK_TIMEOUT_MS`。

处理：

- 任务状态 `FAILED`。
- `errorCode=TASK_TIMEOUT`。
- 写入 `task_log`。

### 可观测性

每条日志至少包含：任务 ID、事件、详情、状态、错误码、Agent、机器、时间。后台任务详情页按时间线展示，录屏时可以直接证明故障可定位。

## 9. Mermaid 架构图

源码位于 `docs/architecture.mmd`。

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
```

## 10. 部署启动说明

### 本机 Demo 启动

```powershell
cd D:\lb
node .\backend\server.js
```

另开窗口：

```powershell
cd D:\lb
python .\windows-agent\agent.py
```

浏览器访问：

- `http://localhost:18080/mobile`
- `http://localhost:18080/admin`

### 腾讯会议真实 UI 自动化

安装可选依赖：

```powershell
pip install uiautomation
```

如果腾讯会议路径非默认：

```powershell
$env:TENCENT_MEETING_EXE='C:\Path\To\wemeetapp.exe'
python .\windows-agent\agent.py
```

### 演示模式

```powershell
$env:TENCENT_DEMO_MODE='1'
python .\windows-agent\agent.py
```

演示模式只模拟腾讯会议步骤，搜索电影仍会真实打开浏览器。

### 生产部署建议

- 后端拆分为 API Gateway、Task Service、Agent Service。
- 数据库使用 MySQL，按 `schema.sql` 建表。
- WebSocket 服务接入 Redis Pub/Sub 或消息队列，支持多实例。
- Agent 使用 Windows 服务或计划任务守护运行。
- 任务队列使用 Redis Stream、RabbitMQ、Kafka 或数据库悲观锁。
- 日志接入 OpenTelemetry、ELK 或 Loki。

## 11. Demo 录屏脚本

完整脚本见 `docs/recording-script.md`。关键镜头：

1. 手机 H5 输入“帮我搜索最近热门电影”。
2. 后端创建任务，手机显示任务 ID 和执行中。
3. Windows Agent 自动打开浏览器。
4. 手机显示成功。
5. 后台任务列表出现记录。
6. 后台任务详情展示完整执行链路。
7. 手机 H5 输入“加入腾讯会议1234”。
8. Agent 启动腾讯会议并输入会议号，或演示模式模拟成功。
9. 后台展示成功链路或明确错误码。
10. 运营看板展示总任务数、成功率、失败率、平均耗时、今日任务数。

## 12. 后续扩展路线图

### 云 Windows 集群

支持资源：

- AWS WorkSpaces
- 阿里云云桌面
- Azure Virtual Desktop

设计：

- 引入 `agent_node` 资源池，字段包含区域、规格、租户、能力标签、当前负载、健康状态。
- Task Service 根据任务类型、用户组织、地域、负载和可用能力选择 Agent。
- Agent Service 提供租约机制：任务派发后生成 lease，Agent 定期续约，超时自动回收。
- 自动扩缩容根据队列长度、平均等待时间、Agent CPU/内存、失败率触发。
- 每台云桌面预装浏览器、腾讯会议、RPA 依赖和 Agent 服务。
- 使用镜像模板版本管理，灰度发布 Agent。

任务路由策略：

```text
taskType + orgId + region + capability + queueWait + agentHealth -> agentId
```

扩缩容策略：

- 队列等待超过 30 秒且可用 Agent 小于阈值，扩容。
- 空闲超过 15 分钟，缩容到保底数量。
- 连续失败率超过阈值，隔离节点并告警。

### 多用户体系

新增模型：

- `user`：用户账号、手机号、邮箱、状态。
- `organization`：组织、套餐、计费主体。
- `role`：管理员、运营、普通用户、审计员。
- `permission`：任务创建、任务查看、Agent 管理、看板查看。
- `quota`：每日任务数、并发数、云桌面时长、LLM 调用次数。

关键能力：

- 所有任务带 `user_id` 和 `org_id`。
- 后台按组织隔离数据。
- API Gateway 做 JWT 鉴权和权限校验。
- 配额在任务创建前扣减或预占，失败后按策略返还。
- 审计日志记录用户、IP、设备、操作。

### LLM 能力

可接入：

- OpenAI GPT
- Claude
- DeepSeek
- Qwen

目标：自然语言到 Agent 任务计划。

示例：

用户输入：`明天下午帮我开腾讯会议并邀请团队`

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

工程实现：

- Intent Router 先做规则兜底，再调用 LLM。
- LLM 输出必须经过 JSON Schema 校验。
- 高风险动作需要用户二次确认。
- 计划拆解为多个子任务，使用父子任务表追踪。
- Agent 执行前做能力匹配和权限校验。
- 所有 Prompt、模型版本、输出计划写入审计日志，便于复盘。

### 语音能力

能力链路：

```text
语音输入 -> ASR -> 文本任务 -> Intent Router / LLM Planner -> Agent 执行 -> TTS 结果播报
```

实现建议：

- 移动端接入 Web Audio API 采集语音。
- ASR 可用 Whisper、讯飞、阿里云、腾讯云或浏览器 SpeechRecognition。
- TTS 可用系统 TTS、云 TTS 或 OpenAI 音频模型。
- 语音会话需要保存音频 ID、转写文本、置信度和用户确认结果。
- 对“帮我开会”等含糊指令，系统应追问会议对象、时间、是否立即开始。

### 生产级稳定性

- Agent 本地 watchdog 自动重启。
- 每个 UI 自动化步骤有重试和截图留存。
- 失败时上传窗口截图、控件树和最近日志。
- 后端对任务幂等处理，避免重复执行。
- 支持任务取消、暂停、重试和人工接管。
- 对外部应用版本变化建立 UI 元素选择器版本库。
- 关键链路增加指标：队列等待、派发耗时、执行耗时、成功率、错误码分布。
