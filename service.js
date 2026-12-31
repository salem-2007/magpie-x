import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from 'bun';

const root = dirname(fileURLToPath(import.meta.url));
const dataDir = () => process.env.MAGPIE_X_DATA_DIR || join(root, 'data');
const configPath = () => join(dataDir(), 'config.json');
const credentialsPath = () => join(dataDir(), 'credentials.json');
const readTools = [
  'search_tweets', 'get_tweet_by_id', 'get_tweet_replies', 'get_tweet_quotes',
  'get_user_info', 'get_user_tweets', 'get_user_followers', 'get_user_following',
  'get_trends', 'get_notifications', 'get_mentions', 'get_bookmarks',
  'get_priority_accounts', 'get_priority_timeline', 'read_direct_messages'
];
const writeTools = [
  'post_tweet', 'reply_tweet', 'quote_tweet', 'delete_tweet', 'favorite_tweet',
  'unfavorite_tweet', 'retweet', 'unretweet', 'bookmark_tweet', 'unbookmark_tweet',
  'follow_user', 'unfollow_user', 'send_direct_message', 'share_tweet_via_dm',
  'set_priority_accounts'
];
const allTools = [...readTools, ...writeTools];
const defaultConfig = {
  python: new URL('./.venv/bin/python', import.meta.url).pathname,
  server: new URL('./vendor/x-twikit-mcp/server.py', import.meta.url).pathname,
  enabled: Object.fromEntries([...readTools.map(name => [name, true]), ...writeTools.map(name => [name, false])])
};

let child = null;
let childReady = null;
let nextId = 1;
let pending = new Map();
let toolsCache = null;
let stdoutReader = null;
let restartDelay = 250;
let restarting = Promise.resolve();
let initializePromise = null;
let rpcOverride = null;

const json = (body, status = 200) => Response.json(body, {
  status,
  headers: {'cache-control': 'no-store'}
});
const rpcError = (id, code, message) => ({jsonrpc: '2.0', id: id ?? null, error: {code, message}});

async function loadConfig() {
  await mkdir(dataDir(), {recursive: true});
  try {
    const saved = JSON.parse(await readFile(configPath(), 'utf8'));
    return {
      ...defaultConfig,
      ...saved,
      enabled: {...defaultConfig.enabled, ...(saved.enabled || {})}
    };
  } catch {
    return structuredClone(defaultConfig);
  }
}

async function saveConfig(config) {
  const safe = {
    python: String(config.python || defaultConfig.python),
    server: String(config.server || defaultConfig.server),
    enabled: Object.fromEntries(allTools.map(name => [name, Boolean(config.enabled?.[name])]))
  };
  await mkdir(dataDir(), {recursive: true});
  await writeFile(configPath(), `${JSON.stringify(safe, null, 2)}\n`, {mode: 0o600});
  await chmod(configPath(), 0o600);
  return safe;
}

async function loadCredentials() {
  try {
    const value = JSON.parse(await readFile(credentialsPath(), 'utf8'));
    return value && typeof value.auth_token === 'string' && typeof value.ct0 === 'string' ? value : null;
  } catch {
    return null;
  }
}

function credentialStatus(credentials) {
  if (!credentials) return {configured: false, authToken: null, ct0: null};
  return {
    configured: Boolean(credentials.auth_token && credentials.ct0),
    authToken: credentials.auth_token ? `••••${credentials.auth_token.slice(-4)}` : null,
    ct0: credentials.ct0 ? `••••${credentials.ct0.slice(-4)}` : null
  };
}

function rejectPending(error) {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(error);
  }
  pending.clear();
}

function stopChild(reason = new Error('上游 MCP 进程已退出')) {
  const old = child;
  child = null;
  childReady = null;
  initializePromise = null;
  toolsCache = null;
  rejectPending(reason);
  if (stdoutReader) {
    stdoutReader.cancel().catch(() => {});
    stdoutReader = null;
  }
  if (old && old.exitCode === null) old.kill();
}

async function startChild() {
  if (childReady) return childReady;
  childReady = (async () => {
    const config = await loadConfig();
    const credentials = await loadCredentials();
    const executable = resolve(process.env.MAGPIE_X_PYTHON || config.python);
    const serverFile = resolve(process.env.MAGPIE_X_SERVER || config.server);
    const env = {...process.env};
    delete env.TWITTER_AUTH_TOKEN;
    delete env.TWITTER_CT0;
    delete env.TWITTER_COOKIES_PATH;
    if (credentials?.auth_token && credentials?.ct0) {
      env.TWITTER_AUTH_TOKEN = credentials.auth_token;
      env.TWITTER_CT0 = credentials.ct0;
    }
    const proc = Bun.spawn([executable, serverFile], {
      cwd: dirname(serverFile),
      env,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore'
    });
    child = proc;
    const reader = proc.stdout.getReader();
    stdoutReader = reader;
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const {value, done} = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, {stream: true});
          let newline;
          while ((newline = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            let message;
            try { message = JSON.parse(line); } catch { continue; }
            const entry = pending.get(message.id);
            if (!entry) continue;
            pending.delete(message.id);
            clearTimeout(entry.timer);
            entry.resolve(message);
          }
        }
      } catch {
        if (child === proc) stopChild(new Error('读取上游 MCP 响应失败'));
      }
    })();
    proc.exited.then(code => {
      if (child !== proc) return;
      stopChild(new Error(`上游 MCP 进程退出（${code}）`));
      restarting = restarting.then(async () => {
        await new Promise(resolveWait => setTimeout(resolveWait, restartDelay));
        restartDelay = Math.min(restartDelay * 2, 5000);
        if (!child) await startChild().catch(() => {});
      });
    });
    if (proc.exitCode !== null) throw new Error(`无法启动上游 MCP（${proc.exitCode}）`);
    return proc;
  })().catch(error => {
    stopChild(error);
    throw error;
  });
  return childReady;
}

async function rpc(method, params, hasId = true) {
  if (rpcOverride) return rpcOverride(method, params, hasId);
  const proc = child;
  if (!proc || proc.exitCode !== null) throw new Error('上游 MCP 进程不可用');
  if (!hasId) {
    proc.stdin.write(`${JSON.stringify({jsonrpc: '2.0', method})}\n`);
    await proc.stdin.flush();
    return null;
  }
  const id = nextId++;
  const response = new Promise((resolveResponse, rejectResponse) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectResponse(new Error(`上游 MCP 请求超时：${method}`));
    }, 30000);
    pending.set(id, {resolve: resolveResponse, reject: rejectResponse, timer});
  });
  try {
    proc.stdin.write(`${JSON.stringify({jsonrpc: '2.0', id, method, ...(params === undefined ? {} : {params})})}\n`);
    await proc.stdin.flush();
  } catch (error) {
    const entry = pending.get(id);
    if (entry) clearTimeout(entry.timer);
    pending.delete(id);
    throw error;
  }
  const result = await response;
  if (result.error) throw new Error(result.error.message || '上游 MCP 请求失败');
  restartDelay = 250;
  return result.result;
}

async function ensureInitialized(params = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: {name: 'magpie-x-bridge', version: '1.0.0'}
}) {
  if (!rpcOverride) await startChild();
  if (!initializePromise) {
    initializePromise = (async () => {
      const result = await rpc('initialize', params);
      await rpc('notifications/initialized', undefined, false);
      return result;
    })().catch(error => {
      initializePromise = null;
      throw error;
    });
  }
  return initializePromise;
}

async function getTools() {
  if (toolsCache) return toolsCache;
  await ensureInitialized();
  const result = await rpc('tools/list', {});
  toolsCache = result.tools || [];
  return toolsCache;
}

function enabledTools(tools, config) {
  return tools.filter(tool => allTools.includes(tool.name) && config.enabled[tool.name]);
}

async function handleMcp(message) {
  const hasId = Object.hasOwn(message, 'id');
  if (message.method === 'notifications/initialized') return null;
  if (!hasId) return null;
  if (message.method === 'initialize') {
    return ensureInitialized(message.params);
  }
  if (message.method === 'tools/list') {
    const [tools, config] = await Promise.all([getTools(), loadConfig()]);
    return {tools: enabledTools(tools, config)};
  }
  if (message.method === 'tools/call') {
    const config = await loadConfig();
    const name = message.params?.name;
    if (!allTools.includes(name)) throw Object.assign(new Error(`未知工具：${name}`), {code: -32601});
    if (!config.enabled[name]) throw Object.assign(new Error(`工具 ${name} 当前已关闭，调用被拒绝。`), {code: -32003});
    const credentials = await loadCredentials();
    if (!credentialStatus(credentials).configured) {
      throw Object.assign(new Error('X 凭证未配置；请先在插件页面提交 auth_token 和 ct0。'), {code: -32002});
    }
    return rpc('tools/call', message.params);
  }
  throw Object.assign(new Error(`不支持的 MCP 方法：${message.method}`), {code: -32601});
}

const staticFiles = {
  '/': ['page/ui.html', 'text/html; charset=utf-8'],
  '/index.html': ['page/ui.html', 'text/html; charset=utf-8'],
  '/style.css': ['page/style.css', 'text/css; charset=utf-8'],
  '/app.js': ['page/app.js', 'text/javascript; charset=utf-8']
};

async function routeRequest(request) {
  const url = new URL(request.url);
  if (request.method === 'GET' && staticFiles[url.pathname]) {
    const [file, type] = staticFiles[url.pathname];
    try {
      return new Response(await readFile(join(root, file)), {headers: {'content-type': type, 'cache-control': 'no-store'}});
    } catch {
      return new Response('ui not found', {status: 404});
    }
  }
  if (url.pathname === '/health' && request.method === 'GET') {
    const [credentials, config] = await Promise.all([loadCredentials(), loadConfig()]);
    return json({
      process: child && child.exitCode === null ? 'running' : 'stopped',
      credentials: credentialStatus(credentials),
      enabled: config.enabled,
      readEnabled: readTools.filter(name => config.enabled[name]).length,
      writeEnabled: writeTools.filter(name => config.enabled[name]).length
    });
  }
  if (url.pathname === '/api/config' && request.method === 'GET') {
    const [credentials, config] = await Promise.all([loadCredentials(), loadConfig()]);
    return json({config, credentials: credentialStatus(credentials)});
  }
  if (url.pathname === '/api/config' && request.method === 'POST') {
    try {
      const body = await request.json();
      return json({config: await saveConfig(body)});
    } catch (error) {
      return json({error: `配置保存失败：${error.message}`}, 400);
    }
  }
  if (url.pathname === '/api/credentials' && request.method === 'POST') {
    try {
      const body = await request.json();
      const authToken = String(body.auth_token || '').trim();
      const ct0 = String(body.ct0 || '').trim();
      if (!authToken || !ct0) return json({error: 'auth_token 与 ct0 均不能为空。'}, 400);
      await mkdir(dataDir(), {recursive: true});
      await writeFile(credentialsPath(), `${JSON.stringify({auth_token: authToken, ct0})}\n`, {mode: 0o600});
      await chmod(credentialsPath(), 0o600);
      if (child) stopChild(new Error('凭证已更新，上游 MCP 进程将按需重启'));
      return json({credentials: credentialStatus({auth_token: authToken, ct0})});
    } catch (error) {
      return json({error: `凭证保存失败：${error.message}`}, 500);
    }
  }
  if (url.pathname === '/mcp' && request.method === 'POST') {
    let message;
    try { message = await request.json(); } catch { return json(rpcError(null, -32700, '无效 JSON'), 400); }
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return json(rpcError(message.id, -32600, '无效 JSON-RPC 请求'), 400);
    }
    try {
      const result = await handleMcp(message);
      if (!Object.hasOwn(message, 'id')) return new Response(null, {status: 202});
      return json({jsonrpc: '2.0', id: message.id, result});
    } catch (error) {
      return json(rpcError(message.id, error.code || -32000, error.message || '内部错误'));
    }
  }
  return new Response('not found', {status: 404});
}

// 插件页框架是 sandbox（Origin: null），界面 fetch 需要 CORS 头才能读响应；
// 只放行 null / magpie 自身 / 本机来源。
async function handleRequest(request) {
  const origin = request.headers.get('origin') || '';
  const allowed = origin === 'null' || origin.startsWith('chrome-extension://') || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
  const cors = allowed ? {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type'
  } : {};
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
  const response = await routeRequest(request);
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(response.body, {status: response.status, headers});
}

function setRpcForTests(value) {
  rpcOverride = value;
  initializePromise = null;
  toolsCache = null;
}

const port = Number(process.env.MAGPIE_X_PORT || 34772);
let httpServer = null;
function startService(servicePort = port) {
  if (httpServer) return httpServer;
  httpServer = serve({hostname: '127.0.0.1', port: servicePort, fetch: handleRequest});
  console.log(`[magpie-x] service listening on ${httpServer.hostname}:${httpServer.port}`);
  return httpServer;
}
if (import.meta.main) startService();

export {
  credentialStatus,
  defaultConfig,
  enabledTools,
  handleMcp,
  handleRequest,
  readTools,
  saveConfig,
  setRpcForTests,
  startService,
  stopChild,
  writeTools
};
