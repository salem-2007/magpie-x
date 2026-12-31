document.getElementById('go').onclick = async () => {
  const msg = document.getElementById('msg');
  try {
    const cookies = await chrome.cookies.getAll({domain: 'x.com'});
    const pick = name => cookies.find(c => c.name === name)?.value;
    const auth_token = pick('auth_token'), ct0 = pick('ct0');
    if (!auth_token || !ct0) { msg.textContent = '没找到登录 Cookie，请先在 Chrome 登录 x.com 再点。'; return; }
    const r = await fetch('http://127.0.0.1:34772/api/credentials', {
      method: 'POST', headers: {'content-type': 'text/plain'},
      body: JSON.stringify({auth_token, ct0})
    });
    const d = await r.json();
    msg.textContent = r.ok ? `登录成功：auth_token ${d.credentials.authToken}，ct0 ${d.credentials.ct0}。去 magpie「X」页面看状态。`
                           : '保存失败：' + (d.error || r.status);
  } catch (e) {
    msg.textContent = '连接本机插件失败，确认 magpie-x service 在跑（打开一次「X」页面）。' + e.message;
  }
};
