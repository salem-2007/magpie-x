(() => {
  'use strict';
  const bridge = window.magpie;
  const $ = id => document.getElementById(id);
  const writeNames = ['post_tweet','reply_tweet','quote_tweet','delete_tweet','favorite_tweet','unfavorite_tweet','retweet','unretweet','bookmark_tweet','unbookmark_tweet','follow_user','unfollow_user','send_direct_message','share_tweet_via_dm','set_priority_accounts'];
  let config = null;
  // 界面由 service 自己提供时同源请求即可；bridge 存在时用它的转发地址
  const service = () => String(bridge?.service || '').replace(/\/$/, '');
  const endpoint = () => service() ? `${service()}/mcp` : new URL('mcp', location.href).href;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  async function waitReady() {
    // magpie.service 在 bridge 握手（magpie.ready）完成后才有值，
    // 页面脚本一加载就读会读到空字符串。
    try { await Promise.race([bridge?.ready, new Promise(r => setTimeout(r, 5000))]); } catch {}
  }
  async function request(path, body) {
    await waitReady();
    const response = await fetch(service() ? `${service()}${path}` : path.replace(/^\//, ''), {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : {'content-type':'text/plain'}, // 简单请求免预检，公网中继对 OPTIONS 报 500
      ...(body === undefined ? {} : {body: JSON.stringify(body)})
    });
    const result = await response.json().catch(() => ({error:`HTTP ${response.status}`}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  }
  function renderWrites() {
    $('writes').innerHTML = writeNames.map(name => `<label class="switch"><input type="checkbox" data-tool="${name}" ${config.enabled[name] ? 'checked' : ''}>${esc(name)}</label>`).join('');
  }
  async function load() {
    await waitReady();
    $('endpoint').textContent = endpoint();
    $('agent-config').textContent = JSON.stringify({mcpServers:{x:{url:endpoint(),transport:'streamable-http'}}}, null, 2);
    try {
      const {config: loaded, credentials} = await request('/api/config');
      config = loaded;
      renderWrites();
      $('status').textContent = credentials.configured ? `后端：${(await request('/health')).process} · 凭证：已配置（auth_token ${credentials.authToken}，ct0 ${credentials.ct0}）` : '凭证未配置；MCP 可查询状态与工具清单，工具调用会明确拒绝';
      $('status').className = `status ${credentials.configured ? 'ok' : 'bad'}`;
      const health = await request('/health');
      $('summary').textContent = `只读开关：${health.readEnabled}/15 · 写工具开启：${health.writeEnabled}/15`;
    } catch (error) {
      $('status').textContent = `服务不可用：${error.message}`;
      $('status').className = 'status bad';
    }
  }
  $('refresh').onclick = load;
  $('credentials').onsubmit = async event => {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    $('credential-result').textContent = '正在保存…';
    try {
      const result = await request('/api/credentials', {auth_token:form.get('auth_token'),ct0:form.get('ct0')});
      formEl.reset();
      $('credential-result').textContent = `已配置：auth_token ${result.credentials.authToken}，ct0 ${result.credentials.ct0}`;
      await load();
    } catch (error) {
      $('credential-result').textContent = `保存失败：${error.message}`;
    }
  };
  $('save-config').onclick = async () => {
    for (const input of document.querySelectorAll('[data-tool]')) config.enabled[input.dataset.tool] = input.checked;
    $('save-result').textContent = '正在保存…';
    try {
      const result = await request('/api/config', config);
      config = result.config;
      $('save-result').textContent = '已保存';
      await load();
    } catch (error) {
      $('save-result').textContent = `保存失败：${error.message}`;
    }
  };
  $('run-test').onclick = async () => {
    let args;
    try { args = JSON.parse($('test-args').value); } catch { $('test-result').textContent = '参数不是有效 JSON'; return; }
    $('test-result').textContent = '执行中…';
    try {
      const result = await request('/mcp', {jsonrpc:'2.0',id:Date.now(),method:'tools/call',params:{name:$('test-tool').value,arguments:args}});
      $('test-result').textContent = JSON.stringify(result, null, 2);
    } catch (error) {
      $('test-result').textContent = error.message;
    }
  };
  $('test-tool').onchange = () => {
    const defaults = {
      search_tweets: {query:'Magpie',count:5},
      get_user_tweets: {username:'',count:5},
      get_trends: {category:'trending',count:10}
    };
    $('test-args').value = JSON.stringify(defaults[$('test-tool').value], null, 2);
  };
  load();
})();
