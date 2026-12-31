// magpie 插件页框架 connect-src 'none'，不能 fetch；
// 正确形态是把框架导航到插件自己的 service，由 service 提供界面
// （照 @magpie-community/page-chat 的做法）。
(async () => {
  let target = 'http://127.0.0.1:34772/';
  try {
    await Promise.race([window.magpie?.ready, new Promise(r => setTimeout(r, 3000))]);
    const service = String(window.magpie?.service || '').replace(/\/$/, '');
    if (service) target = service + '/';
    const tokens = window.magpie?.theme?.tokens || {};
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(tokens)) if (v) q.set(k, v);
    if ([...q.keys()].length) target += '?' + q.toString();
  } catch {}
  location.replace(target);
})();
