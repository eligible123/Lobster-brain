const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const RUNTIME = path.join(ROOT, 'runtime');
const DB_FILE = path.join(RUNTIME, 'db.json');
const PORT = Number(process.env.PORT || 18080);
const AGENT_OFFLINE_MS = Number(process.env.AGENT_OFFLINE_MS || 10000);
const TASK_TIMEOUT_MS = Number(process.env.TASK_TIMEOUT_MS || 120000);
const END_STATUS = new Set(['SUCCESS', 'FAILED', 'AGENT_OFFLINE']);
const clients = new Set();
const now = () => new Date().toISOString();

function initDb() {
  fs.mkdirSync(RUNTIME, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ tasks: [], logs: [], agents: {}, counters: { task: 0, log: 0 } }, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

let db = initDb();
const saveDb = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));

function nextId(kind) {
  const key = kind === 'L' ? 'log' : 'task';
  db.counters[key] = (db.counters[key] || 0) + 1;
  return `${kind}${Date.now().toString(36)}${String(db.counters[key]).padStart(5, '0')}`;
}

function parseIntent(text) {
  const raw = String(text || '').trim();
  const compact = raw.replace(/\s+/g, '');
  const meetingId = compact.match(/(?:腾讯会议|会议)?(\d{4,12})/);
  if (/腾讯会议/.test(compact) && /(加入|进|参加)/.test(compact) && meetingId) {
    return { taskType: 'JOIN_MEETING', taskName: '加入腾讯会议', params: { meetingId: meetingId[1] }, confidence: 0.98 };
  }
  if (/腾讯会议/.test(compact) && /(创建|新建|发起|开一个|快速会议)/.test(compact)) {
    return { taskType: 'CREATE_MEETING', taskName: '创建腾讯会议', params: {}, confidence: 0.96 };
  }
  if (/(热门电影|电影|影片|movie|film)/i.test(raw) && /(搜索|找|最近|热门|search|hot)/i.test(raw)) {
    return { taskType: 'SEARCH_MOVIE', taskName: '搜索热门电影', params: { keyword: '热门电影', url: 'https://search.bilibili.com/all?keyword=%E7%83%AD%E9%97%A8%E7%94%B5%E5%BD%B1' }, confidence: 0.97 };
  }
  return { taskType: 'UNKNOWN', taskName: '未知任务', params: {}, confidence: 0.1 };
}

function addLog(taskId, event, detail, ext = {}) {
  const log = { id: nextId('L'), taskId, event, detail, status: ext.status, errorCode: ext.errorCode, agentId: ext.agentId, machineName: ext.machineName, createTime: now() };
  db.logs.push(log);
  return log;
}

function taskDto(task) {
  if (!task) return null;
  return {
    id: task.id,
    taskId: task.id,
    content: task.content,
    taskType: task.taskType,
    taskName: task.taskName,
    params: task.params,
    status: task.status,
    result: task.result,
    errorCode: task.errorCode,
    currentStep: task.currentStep,
    createTime: task.createTime,
    queuedTime: task.queuedTime,
    startTime: task.startTime,
    finishTime: task.finishTime,
    updateTime: task.updateTime,
    agentId: task.agentId,
    machineName: task.machineName,
    durationMs: task.finishTime ? Date.parse(task.finishTime) - Date.parse(task.createTime) : null
  };
}

function wsFrame(text) {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  if (payload.length < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([header, payload]);
}

function sendWs(client, text) {
  try { client.socket.write(wsFrame(text)); } catch (_) { clients.delete(client); }
}

function broadcast(payload) {
  const text = JSON.stringify({ ...payload, serverTime: now() });
  for (const client of [...clients]) {
    if (payload.taskId && client.taskId && client.taskId !== payload.taskId) continue;
    sendWs(client, text);
  }
}

function transition(task, status, step, detail, ext = {}) {
  const previousStatus = task.status;
  task.status = status;
  task.currentStep = step;
  task.updateTime = now();
  if (status === 'QUEUED' && !task.queuedTime) task.queuedTime = task.updateTime;
  if (status === 'RUNNING' && !task.startTime) task.startTime = task.updateTime;
  if (END_STATUS.has(status) && !task.finishTime) task.finishTime = task.updateTime;
  if (ext.result !== undefined) task.result = ext.result;
  if (ext.errorCode !== undefined) task.errorCode = ext.errorCode;
  if (ext.agentId !== undefined) task.agentId = ext.agentId;
  if (ext.machineName !== undefined) task.machineName = ext.machineName;
  const log = addLog(task.id, ext.event || `STATUS_${status}`, detail || step, { status, errorCode: ext.errorCode, agentId: task.agentId, machineName: task.machineName });
  broadcast({ type: 'task.update', taskId: task.id, previousStatus, task: taskDto(task), log });
}

function registerAgent(agentId, machineName) {
  const id = agentId || `agent-${crypto.randomBytes(4).toString('hex')}`;
  const agent = db.agents[id] || { agentId: id, firstSeen: now() };
  agent.machineName = machineName || agent.machineName || 'unknown-windows';
  agent.status = 'ONLINE';
  agent.lastHeartbeat = now();
  agent.offlineTime = null;
  db.agents[id] = agent;
  return agent;
}

function createTask(text) {
  const intent = parseIntent(text);
  const task = {
    id: nextId('T'), content: String(text || '').trim(), taskType: intent.taskType, taskName: intent.taskName,
    params: intent.params, intentConfidence: intent.confidence, status: 'CREATED', result: null, errorCode: null,
    currentStep: '创建任务', createTime: now(), queuedTime: null, startTime: null, finishTime: null, updateTime: now(),
    agentId: null, machineName: null
  };
  db.tasks.unshift(task);
  addLog(task.id, 'TASK_CREATED', `收到自然语言任务：${task.content}`, { status: 'CREATED' });
  addLog(task.id, 'INTENT_ROUTED', `识别为 ${intent.taskType}，置信度 ${intent.confidence}`, { status: 'CREATED' });
  if (intent.taskType === 'UNKNOWN') {
    transition(task, 'FAILED', '无法识别任务意图', 'Intent Router 未匹配到可执行场景', { event: 'UNSUPPORTED_INTENT', errorCode: 'UNSUPPORTED_INTENT' });
  } else {
    transition(task, 'QUEUED', '等待 Windows Agent 拉取', '任务进入待执行队列', { event: 'TASK_QUEUED' });
  }
  saveDb();
  broadcast({ type: 'stats.update', stats: buildStats() });
  return task;
}

function buildStats() {
  const tasks = db.tasks;
  const total = tasks.length;
  const success = tasks.filter(t => t.status === 'SUCCESS').length;
  const failed = tasks.filter(t => t.status === 'FAILED').length;
  const agentOffline = tasks.filter(t => t.status === 'AGENT_OFFLINE').length;
  const running = tasks.filter(t => t.status === 'RUNNING').length;
  const queued = tasks.filter(t => t.status === 'QUEUED').length;
  const todayKey = new Date().toISOString().slice(0, 10);
  const today = tasks.filter(t => String(t.createTime).slice(0, 10) === todayKey).length;
  const durations = tasks.filter(t => t.finishTime).map(t => Math.max(0, Date.parse(t.finishTime) - Date.parse(t.createTime)));
  const byType = tasks.reduce((acc, task) => { acc[task.taskType] = (acc[task.taskType] || 0) + 1; return acc; }, {});
  return {
    total, success, failed, agentOffline, running, queued, today,
    successRate: total ? Number((success / total * 100).toFixed(2)) : 0,
    failedRate: total ? Number(((failed + agentOffline) / total * 100).toFixed(2)) : 0,
    avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
    byType,
    agents: Object.values(db.agents)
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 1024 * 1024) reject(new Error('REQUEST_TOO_LARGE'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (_) { reject(new Error('INVALID_JSON')); }
    });
  });
}

function json(res, code, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
  res.end(body);
}

function text(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

function file(res, filePath) {
  if (!fs.existsSync(filePath)) return text(res, 404, 'Not found');
  const ext = path.extname(filePath).toLowerCase();
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.mmd': 'text/plain; charset=utf-8', '.sql': 'text/plain; charset=utf-8' };
  const body = fs.readFileSync(filePath);
  res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Content-Length': body.length, 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') return json(res, 204, {});
  if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { status: 'ok', time: now(), port: PORT });

  if (req.method === 'POST' && url.pathname === '/task/create') {
    const body = await readBody(req);
    if (!body.text || !String(body.text).trim()) return json(res, 400, { error: 'TEXT_REQUIRED', message: 'text 不能为空' });
    const task = createTask(body.text);
    return json(res, 200, { taskId: task.id, task: taskDto(task) });
  }

  if (req.method === 'GET' && url.pathname === '/task/pull') {
    const agent = registerAgent(url.searchParams.get('agentId'), url.searchParams.get('machineName'));
    const task = [...db.tasks].reverse().find(item => item.status === 'QUEUED');
    if (!task) { saveDb(); return json(res, 200, { task: null, agent, serverTime: now() }); }
    transition(task, 'RUNNING', '派发到 Windows Agent', `任务派发给 ${agent.agentId}`, { event: 'TASK_DISPATCHED', agentId: agent.agentId, machineName: agent.machineName });
    saveDb();
    return json(res, 200, { task: taskDto(task), agent, serverTime: now() });
  }

  if (req.method === 'POST' && url.pathname === '/task/report') {
    const body = await readBody(req);
    const task = db.tasks.find(item => item.id === body.taskId);
    if (!task) return json(res, 404, { error: 'TASK_NOT_FOUND' });
    const agent = registerAgent(body.agentId || task.agentId, body.machineName || task.machineName);
    const status = String(body.status || task.status).toUpperCase();
    if (!['RUNNING', 'SUCCESS', 'FAILED', 'AGENT_OFFLINE'].includes(status)) return json(res, 400, { error: 'INVALID_STATUS' });
    transition(task, status, body.currentStep || status, body.detail || body.message || body.currentStep || status, { event: body.event || 'AGENT_REPORT', result: body.result, errorCode: body.errorCode, agentId: agent.agentId, machineName: agent.machineName });
    saveDb();
    broadcast({ type: 'stats.update', stats: buildStats() });
    return json(res, 200, { ok: true, task: taskDto(task) });
  }

  if (req.method === 'POST' && url.pathname === '/agent/heartbeat') {
    const body = await readBody(req);
    const agent = registerAgent(body.agentId, body.machineName);
    saveDb();
    broadcast({ type: 'agent.update', agent, stats: buildStats() });
    return json(res, 200, { ok: true, agent });
  }

  if (req.method === 'GET' && url.pathname === '/task/list') return json(res, 200, { tasks: db.tasks.map(taskDto) });
  if (req.method === 'GET' && url.pathname === '/task/stats') return json(res, 200, buildStats());
  if (req.method === 'GET' && url.pathname === '/agent/list') return json(res, 200, { agents: Object.values(db.agents) });

  const taskMatch = url.pathname.match(/^\/task\/([^/]+)$/);
  if (req.method === 'GET' && taskMatch) {
    const task = db.tasks.find(item => item.id === decodeURIComponent(taskMatch[1]));
    if (!task) return json(res, 404, { error: 'TASK_NOT_FOUND' });
    return json(res, 200, { task: taskDto(task), logs: db.logs.filter(log => log.taskId === task.id) });
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'GET' && url.pathname === '/') return res.writeHead(302, { Location: '/mobile' }).end();
    if (req.method === 'GET' && url.pathname === '/mobile') return file(res, path.join(ROOT, 'frontend', 'index.html'));
    if (req.method === 'GET' && url.pathname === '/admin') return file(res, path.join(ROOT, 'admin', 'index.html'));
    if (req.method === 'GET' && url.pathname === '/admin/echarts-lite.js') return file(res, path.join(ROOT, 'admin', 'echarts-lite.js'));
    if (req.method === 'GET' && url.pathname === '/docs/architecture.mmd') return file(res, path.join(ROOT, 'docs', 'architecture.mmd'));
    if (req.method === 'GET' && url.pathname === '/docs/engineering-plan.md') return file(res, path.join(ROOT, 'docs', 'engineering-plan.md'));
    const handled = await handleApi(req, res, url);
    if (handled !== false) return;
    return json(res, 404, { error: 'NOT_FOUND', path: url.pathname });
  } catch (error) {
    return json(res, 500, { error: error.message || 'INTERNAL_ERROR' });
  }
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') return socket.destroy();
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n'));
  const client = { socket, taskId: url.searchParams.get('taskId') || null };
  clients.add(client);
  socket.on('close', () => clients.delete(client));
  socket.on('error', () => clients.delete(client));
  socket.on('data', () => {});
  sendWs(client, JSON.stringify({ type: 'hello', serverTime: now(), stats: buildStats() }));
});

setInterval(() => {
  let changed = false;
  const current = Date.now();
  for (const agent of Object.values(db.agents)) {
    const last = Date.parse(agent.lastHeartbeat || 0);
    if (agent.status === 'ONLINE' && last && current - last > AGENT_OFFLINE_MS) {
      agent.status = 'OFFLINE';
      agent.offlineTime = now();
      changed = true;
      broadcast({ type: 'agent.update', agent, stats: buildStats() });
      for (const task of db.tasks.filter(item => item.status === 'RUNNING' && item.agentId === agent.agentId)) {
        transition(task, 'AGENT_OFFLINE', '执行节点离线', `Agent ${agent.agentId} 超过 ${AGENT_OFFLINE_MS}ms 未心跳`, { event: 'AGENT_OFFLINE', errorCode: 'AGENT_OFFLINE', agentId: agent.agentId, machineName: agent.machineName });
      }
    }
  }
  for (const task of db.tasks.filter(item => item.status === 'RUNNING' && item.startTime)) {
    if (current - Date.parse(task.startTime) > TASK_TIMEOUT_MS) {
      transition(task, 'FAILED', '任务执行超时', `任务运行超过 ${TASK_TIMEOUT_MS}ms`, { event: 'TASK_TIMEOUT', errorCode: 'TASK_TIMEOUT' });
      changed = true;
    }
  }
  if (changed) { saveDb(); broadcast({ type: 'stats.update', stats: buildStats() }); }
}, 2000);

server.listen(PORT, () => {
  console.log(`Windows task demo server listening on http://localhost:${PORT}`);
  console.log(`Mobile H5: http://localhost:${PORT}/mobile`);
  console.log(`Admin:     http://localhost:${PORT}/admin`);
});

