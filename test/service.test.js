import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialStatus, defaultConfig, handleRequest, readTools, saveConfig, setRpcForTests, stopChild, writeTools } from '../service.js';

const dirs = [];
let credentialsPath;
const testDir = dirname(fileURLToPath(import.meta.url));

async function setup() {
  const dir = await mkdtemp(join(testDir, '.tmp-'));
  dirs.push(dir);
  process.env.MAGPIE_X_DATA_DIR = join(dir, 'data');
  credentialsPath = join(dir, 'data', 'credentials.json');
  const tools = [...readTools, ...writeTools].map(name => ({name, description:name, inputSchema:{type:'object',properties:{}}}));
  setRpcForTests(async method => {
    if (method === 'initialize') return {protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fake-upstream',version:'1'}};
    if (method === 'tools/list') return {tools};
    if (method === 'tools/call') return {content:[{type:'text',text:'fake result'}]};
    return null;
  });
  return dir;
}

afterEach(async () => {
  stopChild();
  setRpcForTests(null);
  process.env.MAGPIE_X_DATA_DIR = '';
  await Promise.all(dirs.splice(0).map(dir => rm(dir, {recursive: true, force: true})));
});

const request = (body, path = '/mcp') => handleRequest(new Request(`http://127.0.0.1:34772${path}`, {
  method: 'POST',
  headers: {'content-type':'application/json'},
  body: JSON.stringify(body)
}));

describe('tool gate defaults and direct calls', () => {
  test('write tools are absent by default and direct disabled call is rejected', async () => {
    await setup();
    await saveConfig(defaultConfig);
    const credentials = await request({auth_token:'fake-auth-1234',ct0:'fake-ct0-5678'}, '/api/credentials');
    expect((await credentials.json()).credentials.configured).toBe(true);
    const listed = await request({jsonrpc:'2.0',id:1,method:'tools/list',params:{}});
    const listedBody = await listed.json();
    expect(listedBody.error).toBeUndefined();
    const names = listedBody.result.tools.map(tool => tool.name);
    expect(names).toEqual(readTools);
    const denied = await request({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'post_tweet',arguments:{text:'not sent'}}});
    expect((await denied.json()).error.message).toContain('当前已关闭');
  });

  test('enabled write tool appears in filtered tool list', async () => {
    await setup();
    await saveConfig({...defaultConfig, enabled:{...defaultConfig.enabled, post_tweet:true}});
    await request({auth_token:'fake-auth-1234',ct0:'fake-ct0-5678'}, '/api/credentials');
    const listed = await request({jsonrpc:'2.0',id:1,method:'tools/list',params:{}});
    expect((await listed.json()).result.tools.map(tool => tool.name)).toContain('post_tweet');
  });
});

describe('credential handling', () => {
  test('status masks values and saved credential file is mode 0600', async () => {
    await setup();
    const status = credentialStatus({auth_token:'secret-auth-1234',ct0:'secret-csrf-5678'});
    expect(status).toEqual({configured:true,authToken:'••••1234',ct0:'••••5678'});
    await request({auth_token:'fake-auth-1234',ct0:'fake-ct0-5678'}, '/api/credentials');
    const info = await stat(credentialsPath);
    expect(info.mode & 0o777).toBe(0o600);
  });
});

describe('MCP status without credentials', () => {
  test('initialize and tools/list report the real backend state with no credentials', async () => {
    await setup();
    const initialize = await request({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}});
    const initBody = await initialize.json();
    expect(initBody.result.serverInfo.name).toBe('fake-upstream');
    const listed = await request({jsonrpc:'2.0',id:2,method:'tools/list',params:{}});
    const names = (await listed.json()).result.tools.map(tool => tool.name);
    expect(names).toEqual(readTools);
    const call = await request({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'search_tweets',arguments:{query:'fake-only'}}});
    expect((await call.json()).error.message).toContain('凭证未配置');
  });
});
